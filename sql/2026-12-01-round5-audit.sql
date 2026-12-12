-- ============================================================
-- 第五轮审计修复（2026-12-01 13:xx）
-- 第四轮堵的是 UPDATE 改状态；这一轮发现同一个洞在 INSERT 上还开着。
-- ============================================================

-- 1) 【P0】直接 INSERT 一张 status='audited' 的单据
--    erp_docs_insert 的 with check 只有 erp_can_doc(type)，没有状态限制，
--    也没有 BEFORE INSERT 守卫。实测仓管账号可以：
--      POST erp_docs {status:'audited', net_amount:9999, ...}
--    一行凭空造出已审核出库单，库存、超退、盘点账面、单据头完整性全部绕过。
--    修：新增 erp_docs_insert_guard，建单只允许 draft。
create or replace function erp_docs_insert_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status is distinct from 'draft' then
    raise exception '新建单据只能是草稿，审核请走审核操作' using errcode = '42501';
  end if;
  if new.audited_at is not null or new.audited_by is not null then
    raise exception '新建单据不能自带审核人和审核时间' using errcode = '42501';
  end if;
  new.rev := 1;
  return new;
end $$;

drop trigger if exists erp_docs_insert_guard_trg on erp_docs;
create trigger erp_docs_insert_guard_trg before insert on erp_docs
  for each row execute function erp_docs_insert_guard();

-- 2) 【P1】管理员可直接改已审核单据的明细
--    erp_lines_write 允许 draft 或 管理员。管理员改已审核单据的明细（改数量、加一行），
--    库存立刻变化，但单据还是「已审核」，等于绕开反审核的负库存检查。
--    修：明细只允许挂在非已审核单据上（草稿、作废单都可写，作废单不参与记账）。
alter policy erp_lines_write on erp_doc_lines
  using (exists (select 1 from erp_docs d
                  where d.id = erp_doc_lines.doc_id
                    and erp_can_doc(d.type)
                    and d.status <> 'audited'))
  with check (exists (select 1 from erp_docs d
                       where d.id = erp_doc_lines.doc_id
                         and erp_can_doc(d.type)
                         and d.status <> 'audited'));

-- 3) 【P1】审核时不重算金额，只信客户端写进去的数字
--    erp_save_doc 会算，但直接 INSERT 的草稿可以带任意金额；审核也不校验，
--    于是「10 件出库、应收 0 元」这种账能落库。
--    修：审核时按明细重算净额/税额/价税合计（税率取 erp_settings）。
create or replace function erp_audit_doc(p_id text, p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_doc     erp_docs;
  v_line    erp_doc_lines;
  v_pid     text;
  v_need    numeric;
  v_avail   numeric;
  v_net     numeric;
  v_book    numeric;
  v_now     numeric;
  v_out     text;
  v_over    jsonb := '[]'::jsonb;
  v_need_map jsonb;
  v_pname   text;
  v_msg     text;
  v_rate    numeric := 0.13;
  v_tax     numeric;
  v_total   numeric;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'msg', '未登录，不能审核单据');
  end if;
  if not erp_can_read() then
    return jsonb_build_object('ok', false, 'code', 'pending', 'msg', '账号还在等待审批，不能审核单据');
  end if;

  select * into v_doc from erp_docs where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'missing', 'msg', '单据不存在或已被删除，请刷新列表');
  end if;
  if v_doc.status = 'audited' then
    return jsonb_build_object('ok', false, 'code', 'audited', 'msg', '单据已审核');
  end if;
  if v_doc.status = 'void' then
    return jsonb_build_object('ok', false, 'code', 'void', 'msg', '单据已作废，不能审核');
  end if;
  if not erp_can_doc(v_doc.type) then
    return jsonb_build_object('ok', false, 'code', 'denied', 'msg', '你的角色不能审核这张单据');
  end if;
  if p_force and not erp_is_admin() then
    return jsonb_build_object('ok', false, 'code', 'denied', 'msg', '只有管理员可以强制审核');
  end if;

  -- 0) 单据头完整性
  if v_doc.type in ('pur-in','pur-return','sal-out','sal-return','transfer','stocktake')
     and v_doc.warehouse_id is null then
    return jsonb_build_object('ok', false, 'code', 'head',
      'msg', '单据没有指定仓库，库存无法记账，请先选择仓库');
  end if;
  if v_doc.type in ('pur-in','pur-return','sal-out','sal-return')
     and v_doc.partner_id is null then
    return jsonb_build_object('ok', false, 'code', 'head',
      'msg', '单据没有指定往来单位，应收应付挂不上账，请先选择客户或供应商');
  end if;
  if v_doc.type = 'transfer'
     and (v_doc.to_warehouse_id is null or v_doc.to_warehouse_id = v_doc.warehouse_id) then
    return jsonb_build_object('ok', false, 'code', 'head',
      'msg', '调拨单的调入仓库不能为空，也不能和调出仓库相同');
  end if;

  select jsonb_object_agg(s.product_id, s.qty) into v_need_map
    from (select product_id, sum(qty) as qty from erp_doc_lines where doc_id = p_id group by product_id) s;
  if v_need_map is null then
    return jsonb_build_object('ok', false, 'code', 'empty', 'msg', '单据没有明细，不能审核');
  end if;

  -- 锁顺序统一：先往来单位，再按商品 id 排序逐个加，避免死锁
  if v_doc.partner_id is not null then
    perform pg_advisory_xact_lock(hashtext('erp:partner:' || v_doc.partner_id));
  end if;
  for v_pid in select distinct product_id from erp_doc_lines where doc_id = p_id order by product_id loop
    perform pg_advisory_xact_lock(hashtext('erp:prod:' || v_pid));
  end loop;

  if v_doc.type <> 'stocktake' then
    select key, value::numeric into v_pid, v_need
      from jsonb_each_text(v_need_map) where value::numeric <= 0 limit 1;
    if v_pid is not null then
      select name into v_pname from erp_products where id = v_pid;
      return jsonb_build_object('ok', false, 'code', 'qty',
        'msg', coalesce(v_pname, v_pid) || ' 的数量必须大于 0');
    end if;
    v_pid := null;
  end if;

  if v_doc.type in ('sal-out', 'pur-return', 'transfer') then
    for v_pid, v_need in
      select key, value::numeric from jsonb_each_text(v_need_map) order by key
    loop
      v_avail := erp_stock_of(v_pid, v_doc.warehouse_id);
      if v_avail < v_need then
        select name into v_pname from erp_products where id = v_pid;
        return jsonb_build_object('ok', false, 'code', 'stock',
          'msg', coalesce(v_pname, v_pid) || ' 库存不足（现存 ' || trim(to_char(v_avail, 'FM999999990.######'))
                 || '，需要 ' || trim(to_char(v_need, 'FM999999990.######')) || '）');
      end if;
    end loop;
    v_pid := null;
  end if;

  if v_doc.type in ('sal-return', 'pur-return') and not p_force then
    v_out := case when v_doc.type = 'sal-return' then 'sal-out' else 'pur-in' end;
    for v_pid, v_need in
      select key, value::numeric from jsonb_each_text(v_need_map) order by key
    loop
      select coalesce(sum(case when d.type = v_out then l.qty else -l.qty end), 0) into v_net
        from erp_doc_lines l
        join erp_docs d on d.id = l.doc_id
       where d.status = 'audited'
         and l.product_id = v_pid
         and d.type in (v_out, v_doc.type)
         and (v_doc.partner_id is null or d.partner_id = v_doc.partner_id);
      if v_need - v_net > 0.0001 then
        v_over := v_over || jsonb_build_object('pid', v_pid, 'qty', v_need, 'left', v_net);
      end if;
    end loop;
    if jsonb_array_length(v_over) > 0 then
      v_msg := case when v_doc.type = 'sal-return'
                 then '累计净销售不够退：可退量 = 已审核销售出库 − 已审核销售退货。'
                 else '累计净入库不够退：可退量 = 已审核采购入库 − 已审核采购退货。' end;
      return jsonb_build_object('ok', false, 'code', 'over-return', 'over', v_over,
        'canForce', erp_is_admin(), 'msg', v_msg);
    end if;
    v_pid := null;
  end if;

  if v_doc.type = 'stocktake' then
    for v_line in select * from erp_doc_lines where doc_id = p_id order by line_no loop
      if v_line.qty < 0 then
        select name into v_pname from erp_products where id = v_line.product_id;
        return jsonb_build_object('ok', false, 'code', 'qty',
          'msg', coalesce(v_pname, v_line.product_id) || ' 的实盘数量不能是负数');
      end if;
      v_now  := erp_stock_of(v_line.product_id, v_doc.warehouse_id);
      v_book := coalesce(v_line.book_qty, 0);
      if abs(v_now - v_book) > 0.0001 then
        select name into v_pname from erp_products where id = v_line.product_id;
        return jsonb_build_object('ok', false, 'code', 'stale-book',
          'msg', coalesce(v_pname, v_line.product_id) || ' 的账面数已从 '
                 || trim(to_char(v_book, 'FM999999990.######')) || ' 变成 '
                 || trim(to_char(v_now, 'FM999999990.######'))
                 || '（盘点后有出入库）。请重新取账面后再审核。');
      end if;
    end loop;
  end if;

  -- 金额以明细为准重算，不采信单据头上的数字
  select coalesce(sum(round(l.qty * l.price, 2)), 0) into v_net
    from erp_doc_lines l where l.doc_id = p_id;
  v_net := round(v_net, 2);
  select coalesce(tax_rate, 0.13) into v_rate from erp_settings where id = 1;
  v_rate  := coalesce(v_rate, 0.13);
  v_tax   := round(v_net * v_rate, 2);
  v_total := round(v_net + v_tax, 2);

  perform set_config('erp.status_ok', 'on', true);

  update erp_docs
     set status = 'audited', audited_at = now(), audited_by = auth.uid(),
         net_amount = v_net, tax_amount = v_tax, total_amount = v_total
   where id = p_id and status = 'draft'
   returning * into v_doc;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'race', 'msg', '审核失败：单据已被他人改动，请刷新后重试');
  end if;

  return jsonb_build_object('ok', true, 'doc', to_jsonb(v_doc));
end $$;

-- 4) 【P1】期初库存随时可改，等于改写全部历史库存
--    已审核单据存在时改 openings，历史每一张报表的库存、成本都会跟着变，
--    而且没有任何痕迹。修：有已审核单据的商品不允许改期初，改用盘点单调整。
create or replace function erp_products_openings_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.openings is distinct from old.openings
     and exists (select 1 from erp_doc_lines l join erp_docs d on d.id = l.doc_id
                  where l.product_id = new.id and d.status = 'audited') then
    raise exception '商品「%」已有审核过的单据，不能直接改期初库存（会让历史库存和报表一起变）。请用库存盘点单调整。', new.name
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists erp_products_openings_guard_trg on erp_products;
create trigger erp_products_openings_guard_trg before update on erp_products
  for each row execute function erp_products_openings_guard();

-- 5) 【P2】收付款单可以不挂往来单位
--    不挂往来单位的收款不进任何应收，钱在列表里但账上消失。前端强制选，接口没管。
create or replace function erp_payments_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.partner_id is null then
    raise exception '收付款单必须指定往来单位' using errcode = '23514';
  end if;
  if new.amount <= 0 then
    raise exception '收付款金额必须大于 0' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists erp_payments_guard_trg on erp_payments;
create trigger erp_payments_guard_trg before insert or update on erp_payments
  for each row execute function erp_payments_guard();

-- 6) 【P3】待审批账号也能取单号，空烧号
create or replace function erp_next_no(p_prefix text, p_period text) returns text
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if auth.uid() is not null and not erp_can_read() then
    raise exception '账号还在等待审批，不能取单号' using errcode = '42501';
  end if;
  insert into erp_counters(prefix, period, seq) values (p_prefix, p_period, 1)
  on conflict (prefix, period) do update set seq = erp_counters.seq + 1
  returning seq into n;
  return p_prefix || '-' || replace(p_period, '-', '') || '-' || lpad(n::text, 3, '0');
end $$;

-- ============================================================
-- 第四轮审计修复（2026-12-01）
-- 1) 单据状态只能由 erp_audit_doc / erp_unaudit_doc / erp_void_doc 变更
--    之前 RLS 只校验 erp_can_doc(type)，谁都能直接 PATCH status='audited'，
--    绕过库存、超退、盘点账面全部校验。
-- 2) 审核前校验单据头完整性：缺仓库 / 缺往来单位 / 调拨同仓，
--    都会让库存或往来账悄悄错位（库存记到 wh=null 上等于凭空消失）。
-- 3) 清空账套改为服务端事务（erp_clear_all），前端不再一张表一张表删。
-- 已执行；下方为最终生效版本，可直接重放。
-- ============================================================

-- ---------- 0. 清空账套（管理员，单事务，按外键依赖顺序） ----------
create or replace function erp_clear_all() returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  if not erp_is_admin() then
    raise exception '只有管理员可以清空账套数据' using errcode = '42501';
  end if;
  delete from erp_doc_lines;
  delete from erp_docs;
  delete from erp_payments;
  delete from erp_products;
  delete from erp_partners;
  delete from erp_warehouses;
  delete from erp_counters;
  delete from erp_tombstones;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function erp_clear_all() from public;
revoke all on function erp_clear_all() from anon;
grant execute on function erp_clear_all() to authenticated;

-- ---------- 1. 状态变更守卫 ----------
create or replace function erp_docs_status_guard() returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- 直接改状态必须由服务端函数放行（事务级标记），否则一律拒绝
  if new.status is distinct from old.status
     and coalesce(current_setting('erp.status_ok', true), '') <> 'on' then
    raise exception '单据状态只能通过审核 / 反审核 / 作废操作变更，不能直接修改'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists erp_docs_status_guard_trg on erp_docs;
create trigger erp_docs_status_guard_trg
  before update on erp_docs
  for each row execute function erp_docs_status_guard();

-- ---------- 2. 审核：单据头完整性 + 状态放行标记 ----------
create or replace function erp_audit_doc(p_id text, p_force boolean)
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

  -- 0) 单据头完整性：缺了这些字段审核通过了，账也是错的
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

  -- 1) 数量必须为正（盘点单的实盘数下面单独校验）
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

  -- 2) 出库类单据校验可用库存（锁内重算，不信前端）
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

  -- 3) 退货不得超过累计净流量（按往来单位 × 商品，锁内重算）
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

  -- 4) 盘点：账面快照必须还等于当前库存，否则期间有出入库，实盘会被冲掉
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

  -- 状态变更放行标记：只对本次事务有效
  perform set_config('erp.status_ok', 'on', true);

  update erp_docs set status = 'audited', audited_at = now(), audited_by = auth.uid()
   where id = p_id and status = 'draft'
   returning * into v_doc;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'race', 'msg', '审核失败：单据已被他人改动，请刷新后重试');
  end if;

  return jsonb_build_object('ok', true, 'doc', to_jsonb(v_doc));
end $$;

-- ---------- 3. 反审核：放行标记 ----------
create or replace function erp_unaudit_doc(p_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_doc   erp_docs;
  v_need  numeric;
  v_avail numeric;
  v_pid   text;
  v_pname text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'msg', '未登录，不能反审核');
  end if;
  if not erp_can_read() then
    return jsonb_build_object('ok', false, 'code', 'pending', 'msg', '账号还在等待审批');
  end if;

  select * into v_doc from erp_docs where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'missing', 'msg', '单据不存在');
  end if;
  if v_doc.status <> 'audited' then
    return jsonb_build_object('ok', false, 'code', 'status', 'msg', '单据未审核，不能反审核');
  end if;
  if not erp_can_doc(v_doc.type) then
    return jsonb_build_object('ok', false, 'code', 'denied', 'msg', '你的角色不能反审核这张单据');
  end if;

  if v_doc.partner_id is not null then
    perform pg_advisory_xact_lock(hashtext('erp:partner:' || v_doc.partner_id));
  end if;
  for v_pid in select distinct product_id from erp_doc_lines where doc_id = p_id order by product_id loop
    perform pg_advisory_xact_lock(hashtext('erp:prod:' || v_pid));
  end loop;

  -- 入库类反审核会把货抽走，不能做成负库存
  if v_doc.type in ('pur-in', 'sal-return') then
    for v_pid, v_need in
      select product_id, sum(qty) from erp_doc_lines where doc_id = p_id group by product_id order by 1
    loop
      v_avail := erp_stock_of(v_pid, v_doc.warehouse_id);
      if v_avail - v_need < -0.0001 then
        select name into v_pname from erp_products where id = v_pid;
        return jsonb_build_object('ok', false, 'code', 'stock',
          'msg', coalesce(v_pname, v_pid) || ' 现存 '
                 || trim(to_char(v_avail, 'FM999999990.######')) || '，反审核后将是 '
                 || trim(to_char(v_avail - v_need, 'FM999999990.######')) || '，请先处理后续出库');
      end if;
    end loop;
  end if;

  perform set_config('erp.status_ok', 'on', true);

  update erp_docs set status = 'draft', audited_at = null, audited_by = null
   where id = p_id and status = 'audited'
   returning * into v_doc;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'race', 'msg', '反审核失败：单据已被他人改动');
  end if;
  return jsonb_build_object('ok', true, 'doc', to_jsonb(v_doc));
end $$;

-- ---------- 4. 作废：放行标记 ----------
create or replace function erp_void_doc(p_id text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_doc    erp_docs;
  v_r      jsonb;
  v_extra  text;
  v_remark text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'msg', '未登录，不能作废');
  end if;
  select * into v_doc from erp_docs where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'missing', 'msg', '单据不存在');
  end if;
  if v_doc.status = 'void' then
    return jsonb_build_object('ok', false, 'code', 'status', 'msg', '单据已经作废了');
  end if;
  if not erp_can_doc(v_doc.type) then
    return jsonb_build_object('ok', false, 'code', 'denied', 'msg', '你的角色不能作废这张单据');
  end if;

  -- 已审核的先反审核（同一事务，失败则整单作废也失败）
  if v_doc.status = 'audited' then
    v_r := erp_unaudit_doc(p_id);
    if not coalesce((v_r->>'ok')::boolean, false) then
      return v_r;
    end if;
    select * into v_doc from erp_docs where id = p_id for update;
  end if;

  v_extra := btrim(coalesce(p_reason, ''));
  v_remark := case when v_extra <> ''
    then left(coalesce(nullif(v_doc.remark, '') || '；', '') || '作废原因：' || v_extra, 500)
    else coalesce(v_doc.remark, '') end;

  perform set_config('erp.status_ok', 'on', true);

  update erp_docs set status = 'void', remark = v_remark
   where id = p_id and status <> 'void'
   returning * into v_doc;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'race', 'msg', '作废失败：单据已被他人变动');
  end if;
  return jsonb_build_object('ok', true, 'doc', to_jsonb(v_doc), 'msg', '已作废');
end $$;

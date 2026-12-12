-- ============================================================
-- 云贸通 ERP · 完整建库脚本（唯一初始化入口）
-- ============================================================
-- 用法：在 WorkBuddy 云服务应用里，用 MCP 工具 workbuddy_cloudservice_db_exec_sql
--       逐条执行下面每一条语句；mode = migrate（DDL / RLS / GRANT）。
--       exec_sql 一次只收一条语句，请按 `;` 分号 + 注释块切分开喂。
--
-- 顺序：1 建表 → 2 索引/约束 → 3 基础函数 → 4 业务函数 → 5 触发器
--       → 6 启用 RLS → 7 GRANT → 8 POLICY → 9 种子数据
--
-- 说明：
--  - 这是从运行中的生产账套反向导出的最终生效结构，已含 round4/round5 审计修复。
--  - 单据 erp_docs 是唯一事实来源；库存/往来/凭证全部由函数实时推算，不存冗余表。
--  - 本脚本只建结构 + 一条公司种子，不含任何业务数据。
--  - auth.uid() / authenticated / anon 由 WorkBuddy 云平台提供，勿改。
-- ============================================================


-- ---------- 1. 建表 ----------

CREATE TABLE erp_settings (
  id integer PRIMARY KEY DEFAULT 1,
  company text NOT NULL DEFAULT '',
  short_name text NOT NULL DEFAULT '',
  tax_no text DEFAULT '',
  period_start date NOT NULL DEFAULT '2026-01-01',
  tax_rate numeric NOT NULL DEFAULT 0.13,
  address text DEFAULT '',
  phone text DEFAULT '',
  accountant text DEFAULT '',
  currency text NOT NULL DEFAULT '人民币',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erp_members (
  owner_id text PRIMARY KEY DEFAULT '',
  name text DEFAULT '',
  role text NOT NULL DEFAULT 'viewer',
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erp_warehouses (
  id text PRIMARY KEY DEFAULT '',
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  keeper text DEFAULT '',
  address text DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erp_products (
  id text PRIMARY KEY DEFAULT '',
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  spec text DEFAULT '',
  unit text NOT NULL DEFAULT '件',
  category text DEFAULT '',
  cost numeric NOT NULL DEFAULT 0,
  price numeric NOT NULL DEFAULT 0,
  safe numeric NOT NULL DEFAULT 0,
  openings jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erp_partners (
  id text PRIMARY KEY DEFAULT '',
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  contact text DEFAULT '',
  phone text DEFAULT '',
  credit numeric NOT NULL DEFAULT 0,
  type text NOT NULL DEFAULT '',
  level text DEFAULT 'B',
  settle text DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erp_docs (
  id text PRIMARY KEY DEFAULT '',
  no text NOT NULL DEFAULT '',
  type text NOT NULL DEFAULT '',
  doc_date date NOT NULL DEFAULT '',
  partner_id text DEFAULT '',
  warehouse_id text DEFAULT '',
  to_warehouse_id text DEFAULT '',
  clerk text DEFAULT '',
  remark text DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  net_amount numeric NOT NULL DEFAULT 0,
  tax_amount numeric NOT NULL DEFAULT 0,
  total_amount numeric NOT NULL DEFAULT 0,
  created_by text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  audited_by text DEFAULT '',
  audited_at timestamptz DEFAULT '',
  rev integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text DEFAULT ''
);

CREATE TABLE erp_doc_lines (
  id bigint PRIMARY KEY DEFAULT '',
  doc_id text NOT NULL DEFAULT '',
  line_no integer NOT NULL DEFAULT '',
  product_id text NOT NULL DEFAULT '',
  qty numeric NOT NULL DEFAULT 0,
  price numeric NOT NULL DEFAULT 0,
  book_qty numeric DEFAULT '',
  remark text DEFAULT ''
);

CREATE TABLE erp_payments (
  id text PRIMARY KEY DEFAULT '',
  no text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT '',
  pay_date date NOT NULL DEFAULT '',
  partner_id text DEFAULT '',
  amount numeric NOT NULL DEFAULT 0,
  method text DEFAULT '',
  remark text DEFAULT '',
  clerk text DEFAULT '',
  created_by text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erp_counters (
  prefix text NOT NULL DEFAULT '',
  period text NOT NULL DEFAULT '',
  seq integer NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, period)
);

CREATE TABLE erp_tombstones (
  kind text NOT NULL DEFAULT '',
  id text NOT NULL DEFAULT '',
  deleted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);


-- ---------- 2. 索引 + 外键 ----------

CREATE UNIQUE INDEX erp_docs_no_key ON erp_docs (no);
CREATE INDEX erp_docs_date_idx ON erp_docs (doc_date, type);
CREATE INDEX erp_docs_partner_idx ON erp_docs (partner_id, doc_date);
CREATE INDEX erp_doc_lines_doc_idx ON erp_doc_lines (doc_id);
CREATE UNIQUE INDEX erp_products_code_key ON erp_products (code);
CREATE UNIQUE INDEX erp_partners_code_key ON erp_partners (code);
CREATE UNIQUE INDEX erp_payments_no_key ON erp_payments (no);

ALTER TABLE erp_doc_lines ADD CONSTRAINT erp_doc_lines_doc_id_fkey
  FOREIGN KEY (doc_id) REFERENCES erp_docs(id) ON DELETE CASCADE;
ALTER TABLE erp_doc_lines ADD CONSTRAINT erp_doc_lines_product_fk
  FOREIGN KEY (product_id) REFERENCES erp_products(id) ON DELETE RESTRICT;
ALTER TABLE erp_docs ADD CONSTRAINT erp_docs_partner_fk
  FOREIGN KEY (partner_id) REFERENCES erp_partners(id) ON DELETE RESTRICT;
ALTER TABLE erp_docs ADD CONSTRAINT erp_docs_warehouse_fk
  FOREIGN KEY (warehouse_id) REFERENCES erp_warehouses(id) ON DELETE RESTRICT;
ALTER TABLE erp_docs ADD CONSTRAINT erp_docs_to_warehouse_fk
  FOREIGN KEY (to_warehouse_id) REFERENCES erp_warehouses(id) ON DELETE RESTRICT;
ALTER TABLE erp_payments ADD CONSTRAINT erp_payments_partner_fk
  FOREIGN KEY (partner_id) REFERENCES erp_partners(id) ON DELETE RESTRICT;


-- ---------- 3. 基础函数（角色 / 权限 / 取号） ----------

CREATE OR REPLACE FUNCTION public.erp_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ SELECT coalesce((SELECT CASE WHEN active THEN role ELSE 'pending' END FROM erp_members WHERE owner_id = auth.uid()), 'pending') $function$;

CREATE OR REPLACE FUNCTION public.erp_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ SELECT EXISTS (SELECT 1 FROM erp_members m WHERE m.owner_id = auth.uid() AND m.role = 'admin' AND m.active) $function$;

CREATE OR REPLACE FUNCTION public.erp_can_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ SELECT EXISTS (SELECT 1 FROM erp_members m WHERE m.owner_id = auth.uid() AND m.active) $function$;

CREATE OR REPLACE FUNCTION public.erp_can_write() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ SELECT EXISTS (SELECT 1 FROM erp_members m WHERE m.owner_id = auth.uid() AND m.active AND m.role <> 'viewer') $function$;

CREATE OR REPLACE FUNCTION public.erp_can_cost() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM erp_members m WHERE m.owner_id = auth.uid() AND m.active AND m.role IN ('admin','finance','clerk'))
$function$;

CREATE OR REPLACE FUNCTION public.erp_can_doc(p_type text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ SELECT CASE erp_role() WHEN 'admin' THEN true WHEN 'clerk' THEN p_type IN ('pur-order','pur-in','pur-return','sal-order','sal-out','sal-return') WHEN 'warehouse' THEN p_type IN ('pur-in','pur-return','sal-out','sal-return','transfer','stocktake') ELSE false END $function$;

CREATE OR REPLACE FUNCTION public.erp_bootstrap(p_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE me text; r text; act boolean;
BEGIN
  me := auth.uid();
  IF me IS NULL THEN RETURN 'pending'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('erp_bootstrap_init'));
  SELECT role, active INTO r, act FROM erp_members WHERE owner_id = me;
  IF r IS NOT NULL THEN
    IF act THEN RETURN r; ELSE RETURN 'pending'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM erp_members) THEN
    INSERT INTO erp_members(owner_id, name, role, active) VALUES (me, coalesce(p_name, ''), 'viewer', false);
    RETURN 'pending';
  END IF;
  INSERT INTO erp_members(owner_id, name, role, active) VALUES (me, coalesce(p_name, ''), 'admin', true);
  RETURN 'admin';
END $function$;

CREATE OR REPLACE FUNCTION public.erp_next_no(p_prefix text, p_period text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$ declare n int; begin if auth.uid() is not null and not erp_can_read() then raise exception '账号还在等待审批，不能取单号' using errcode = '42501'; end if; insert into erp_counters(prefix, period, seq) values (p_prefix, p_period, 1) on conflict (prefix, period) do update set seq = erp_counters.seq + 1 returning seq into n; return p_prefix || '-' || replace(p_period, '-', '') || '-' || lpad(n::text, 3, '0'); end $function$;

CREATE OR REPLACE FUNCTION public.erp_list_products() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT coalesce(jsonb_agg(row_to_json(x) ORDER BY x.code), '[]'::jsonb)
  FROM (
    SELECT p.id, p.code, p.name, p.spec, p.unit, p.category,
           CASE WHEN erp_can_cost() THEN p.cost END AS cost,
           p.price, p.safe, p.openings, p.active
    FROM erp_products p
    WHERE erp_can_read()
  ) x
$function$;

CREATE OR REPLACE FUNCTION public.erp_stock_of(p_product text, p_warehouse text DEFAULT NULL::text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  with op as (
    select e.key as wh, sum((e.value)::numeric) as qty
      from public.erp_products p
      cross join lateral jsonb_each_text(coalesce(p.openings, '{}'::jsonb)) e
     where p.id = p_product
     group by e.key
  ),
  base as (
    select d.warehouse_id as wh,
           case d.type
             when 'pur-in' then l.qty
             when 'sal-return' then l.qty
             when 'pur-return' then -l.qty
             when 'sal-out' then -l.qty
             when 'transfer' then -l.qty
             when 'stocktake' then coalesce(l.qty, 0) - coalesce(l.book_qty, 0)
             else 0
           end as qty
      from public.erp_doc_lines l
      join public.erp_docs d on d.id = l.doc_id
     where l.product_id = p_product
       and d.status = 'audited'
  ),
  trans_in as (
    select d.to_warehouse_id as wh, l.qty as qty
      from public.erp_doc_lines l
      join public.erp_docs d on d.id = l.doc_id
     where l.product_id = p_product
       and d.status = 'audited'
       and d.type = 'transfer'
  ),
  allrows as (
    select wh, qty from op
    union all select wh, qty from base
    union all select wh, qty from trans_in
  )
  select coalesce(sum(qty), 0)::numeric
    from allrows
   where wh is not null
     and (p_warehouse is null or wh = p_warehouse);
$function$;


-- ---------- 4. 业务函数（单据保存 / 审核 / 反审核 / 作废 / 删除 / 同步） ----------

CREATE OR REPLACE FUNCTION public.erp_save_doc(p_doc jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE
  v_id     text := nullif(btrim(coalesce(p_doc->>'id','')), '');
  v_type   text := nullif(btrim(coalesce(p_doc->>'type','')), '');
  v_status text;
  v_base   int;
  v_rev    int;
  v_no     text;
  v_prefix text;
  v_date   date;
  v_old    text;
  v_force  boolean := coalesce((p_doc->>'force')::boolean, false);
  v_net    numeric := 0;
  v_tax    numeric;
  v_total  numeric;
  v_line   jsonb;
  v_i      int := 0;
  v_row    erp_docs;
BEGIN
  IF v_id   IS NULL THEN RAISE EXCEPTION '单据 ID 不能为空';   END IF;
  IF v_type IS NULL THEN RAISE EXCEPTION '单据类型不能为空';    END IF;
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '未登录，不能保存单据'; END IF;
  IF NOT erp_can_doc(v_type) THEN RAISE EXCEPTION '你的角色不能保存这类单据'; END IF;

  v_status := coalesce(nullif(btrim(coalesce(p_doc->>'status','')), ''), 'draft');
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION '保存只能提交草稿，审核请走审核按钮';
  END IF;

  v_prefix := CASE v_type
    WHEN 'pur-order'  THEN 'CGDD'
    WHEN 'pur-in'     THEN 'CGRK'
    WHEN 'pur-return' THEN 'CGTH'
    WHEN 'sal-order'  THEN 'XSDD'
    WHEN 'sal-out'    THEN 'XSCK'
    WHEN 'sal-return' THEN 'XSTH'
    WHEN 'transfer'   THEN 'KCDB'
    WHEN 'stocktake'  THEN 'KCPD'
    ELSE NULL END;
  IF v_prefix IS NULL THEN RAISE EXCEPTION '未知的单据类型：%', v_type; END IF;

  BEGIN
    v_date := (p_doc->>'date')::date;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION '单据日期格式不正确';
  END;
  IF v_date IS NULL THEN RAISE EXCEPTION '单据日期不能为空'; END IF;

  BEGIN
    v_base := nullif(btrim(coalesce(p_doc->>'baseRev','')), '')::int;
  EXCEPTION WHEN others THEN
    v_base := NULL;
  END;

  SELECT d.status, d.no, d.rev INTO v_old, v_no, v_rev FROM erp_docs d WHERE d.id = v_id FOR UPDATE;

  IF v_base IS NOT NULL AND v_old IS NULL THEN
    RAISE EXCEPTION '这张单据已被他人删除，请刷新列表' USING ERRCODE = '40001';
  END IF;
  IF v_base IS NOT NULL AND v_rev IS NOT NULL AND v_base <> v_rev THEN
    RAISE EXCEPTION '单据已被他人修改（你在改第 % 版，库里已经是第 % 版）', v_base, v_rev USING ERRCODE = '40001';
  END IF;
  IF v_old IS NOT NULL AND v_base IS NULL AND NOT v_force THEN
    RAISE EXCEPTION '保存已存在的单据必须带上版本号，请刷新后重试' USING ERRCODE = '40001';
  END IF;

  IF v_old = 'audited' THEN RAISE EXCEPTION '已审核单据不能修改，请先反审核'; END IF;
  IF v_old = 'void'    THEN RAISE EXCEPTION '已作废单据不能修改'; END IF;

  IF v_old IS NULL THEN v_no := NULL; END IF;

  IF jsonb_typeof(p_doc->'lines') = 'array' THEN
    FOR v_line IN SELECT * FROM jsonb_array_elements(p_doc->'lines') LOOP
      v_net := v_net + round(coalesce((v_line->>'qty')::numeric,0) * coalesce((v_line->>'price')::numeric,0), 2);
    END LOOP;
  END IF;
  v_net   := round(v_net, 2);
  v_tax   := round(v_net * 0.13, 2);
  v_total := round(v_net + v_tax, 2);

  IF v_no IS NULL THEN
    v_no := erp_next_no(v_prefix, to_char(v_date, 'YYYY-MM'));
  END IF;

  INSERT INTO erp_docs (id, no, type, doc_date, partner_id, warehouse_id, to_warehouse_id,
                        clerk, remark, status, net_amount, tax_amount, total_amount, created_by)
  VALUES (v_id, v_no, v_type, v_date,
          nullif(btrim(coalesce(p_doc->>'partnerId','')), ''),
          nullif(btrim(coalesce(p_doc->>'warehouseId','')), ''),
          nullif(btrim(coalesce(p_doc->>'toWarehouseId','')), ''),
          coalesce(p_doc->>'clerk',''), coalesce(p_doc->>'remark',''), v_status,
          v_net, v_tax, v_total, auth.uid())
  ON CONFLICT (id) DO UPDATE SET
     doc_date        = EXCLUDED.doc_date,
     partner_id      = EXCLUDED.partner_id,
     warehouse_id    = EXCLUDED.warehouse_id,
     to_warehouse_id = EXCLUDED.to_warehouse_id,
     clerk           = EXCLUDED.clerk,
     remark          = EXCLUDED.remark,
     status          = EXCLUDED.status,
     net_amount      = EXCLUDED.net_amount,
     tax_amount      = EXCLUDED.tax_amount,
     total_amount    = EXCLUDED.total_amount
  RETURNING * INTO v_row;

  DELETE FROM erp_doc_lines WHERE doc_id = v_id;

  IF jsonb_typeof(p_doc->'lines') = 'array' THEN
    FOR v_line IN SELECT * FROM jsonb_array_elements(p_doc->'lines') LOOP
      v_i := v_i + 1;
      INSERT INTO erp_doc_lines (doc_id, line_no, product_id, qty, price, book_qty, remark)
      VALUES (v_id, v_i, v_line->>'productId',
              coalesce((v_line->>'qty')::numeric, 0),
              coalesce((v_line->>'price')::numeric, 0),
              CASE WHEN nullif(btrim(coalesce(v_line->>'bookQty','')), '') IS NULL THEN NULL
                   ELSE (v_line->>'bookQty')::numeric END,
              coalesce(v_line->>'remark',''));
    END LOOP;
  END IF;

  RETURN to_jsonb(v_row);
END $function$;

CREATE OR REPLACE FUNCTION public.erp_audit_doc(p_id text, p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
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

  if v_doc.type in ('pur-in','pur-return','sal-out','sal-return','transfer','stocktake')
     and v_doc.warehouse_id is null then
    return jsonb_build_object('ok', false, 'code', 'head', 'msg', '单据没有指定仓库，库存无法记账，请先选择仓库');
  end if;
  if v_doc.type in ('pur-in','pur-return','sal-out','sal-return')
     and v_doc.partner_id is null then
    return jsonb_build_object('ok', false, 'code', 'head', 'msg', '单据没有指定往来单位，应收应付挂不上账，请先选择客户或供应商');
  end if;
  if v_doc.type = 'transfer'
     and (v_doc.to_warehouse_id is null or v_doc.to_warehouse_id = v_doc.warehouse_id) then
    return jsonb_build_object('ok', false, 'code', 'head', 'msg', '调拨单的调入仓库不能为空，也不能和调出仓库相同');
  end if;

  select jsonb_object_agg(s.product_id, s.qty) into v_need_map
    from (select product_id, sum(qty) as qty from erp_doc_lines where doc_id = p_id group by product_id) s;
  if v_need_map is null then
    return jsonb_build_object('ok', false, 'code', 'empty', 'msg', '单据没有明细，不能审核');
  end if;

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
      return jsonb_build_object('ok', false, 'code', 'qty', 'msg', coalesce(v_pname, v_pid) || ' 的数量必须大于 0');
    end if;
    v_pid := null;
  end if;

  if v_doc.type in ('sal-out', 'pur-return', 'transfer') then
    for v_pid, v_need in select key, value::numeric from jsonb_each_text(v_need_map) order by key loop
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
    for v_pid, v_need in select key, value::numeric from jsonb_each_text(v_need_map) order by key loop
      select coalesce(sum(case when d.type = v_out then l.qty else -l.qty end), 0) into v_net
        from erp_doc_lines l join erp_docs d on d.id = l.doc_id
       where d.status = 'audited' and l.product_id = v_pid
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

  select coalesce(sum(round(l.qty * l.price, 2)), 0) into v_net
    from erp_doc_lines l where l.doc_id = p_id;
  v_net := round(v_net, 2);
  select coalesce(tax_rate, 0.13) into v_rate from erp_settings where id = 1;
  v_rate  := coalesce(v_rate, 0.13);
  v_tax   := round(v_net * v_rate, 2);
  v_total := round(v_net + v_tax, 2);

  perform set_config('erp.status_ok', 'on', true);
  update erp_docs
     set status = 'audited', audited_by = auth.uid(), audited_at = now(),
         net_amount = v_net, tax_amount = v_tax, total_amount = v_total
   where id = p_id;
  perform set_config('erp.status_ok', '', true);

  return jsonb_build_object('ok', true, 'id', p_id);
END $function$;

CREATE OR REPLACE FUNCTION public.erp_unaudit_doc(p_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.erp_void_doc(p_id text, p_reason text DEFAULT ''::text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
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
  perform set_config('erp.status_ok', '', true);
  if not found then
    return jsonb_build_object('ok', false, 'code', 'race', 'msg', '作废失败：单据已被他人变动');
  end if;
  return jsonb_build_object('ok', true, 'doc', to_jsonb(v_doc), 'msg', '已作废');
end $function$;

CREATE OR REPLACE FUNCTION public.erp_delete_doc(p_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_doc erp_docs;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'auth', 'msg', '未登录，不能删除单据');
  END IF;
  IF NOT erp_can_read() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'pending', 'msg', '账号还在等待审批');
  END IF;

  SELECT * INTO v_doc FROM erp_docs WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'missing', 'msg', '单据不存在或已被删除');
  END IF;
  IF NOT erp_can_doc(v_doc.type) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'denied', 'msg', '你的角色不能删除这张单据');
  END IF;
  IF v_doc.status = 'audited' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'audited', 'msg', '已审核单据不能删除，请先反审核或作废');
  END IF;
  IF v_doc.status = 'void' AND NOT erp_is_admin() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'denied', 'msg', '已作废单据只有管理员可以删除');
  END IF;
  IF v_doc.status NOT IN ('draft', 'void') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'status', 'msg', '当前状态不允许删除');
  END IF;

  DELETE FROM erp_docs WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'id', p_id);
END $function$;

CREATE OR REPLACE FUNCTION public.erp_sync_counters() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$ BEGIN INSERT INTO erp_counters(prefix, period, seq) SELECT prefix, period, max(seq) FROM (SELECT split_part(no, '-', 1) AS prefix, substring(split_part(no, '-', 2) from 1 for 4) || '-' || substring(split_part(no, '-', 2) from 5 for 2) AS period, split_part(no, '-', 3)::int AS seq FROM erp_docs UNION ALL SELECT split_part(no, '-', 1), substring(split_part(no, '-', 2) from 1 for 4) || '-' || substring(split_part(no, '-', 2) from 5 for 2), split_part(no, '-', 3)::int FROM erp_payments) t GROUP BY prefix, period ON CONFLICT (prefix, period) DO UPDATE SET seq = GREATEST(erp_counters.seq, EXCLUDED.seq); END $function$;

CREATE OR REPLACE FUNCTION public.erp_sync(p_since timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ declare v_now timestamptz := now(); v_out jsonb; begin if not erp_can_read() then raise exception '账号还在等待审批，不能读取账套数据'; end if; v_out := jsonb_build_object('at', v_now, 'docCount', (select count(*) from erp_docs), 'lineCount', (select count(*) from erp_doc_lines), 'paymentCount', (select count(*) from erp_payments), 'productCount', (select count(*) from erp_products), 'partnerCount', (select count(*) from erp_partners), 'warehouseCount', (select count(*) from erp_warehouses), 'memberCount', (select count(*) from erp_members)); if p_since is null then return v_out; end if; return v_out || jsonb_build_object('docs', (select coalesce(jsonb_agg(to_jsonb(d)), '[]'::jsonb) from erp_docs d where d.updated_at > p_since), 'lines', (select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) from erp_doc_lines l where l.doc_id in (select d.id from erp_docs d where d.updated_at > p_since)), 'goneDocs', (select coalesce(jsonb_agg(t.id), '[]'::jsonb) from erp_tombstones t where t.kind = 'doc' and t.deleted_at > p_since), 'payments', (select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) from erp_payments p where p.updated_at > p_since), 'gonePayments', (select coalesce(jsonb_agg(t.id), '[]'::jsonb) from erp_tombstones t where t.kind = 'payment' and t.deleted_at > p_since), 'products', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name, 'spec', x.spec, 'unit', x.unit, 'category', x.category, 'cost', x.cost, 'price', x.price, 'safe', x.safe, 'openings', x.openings, 'active', x.active)), '[]'::jsonb) from (select p.id, p.code, p.name, p.spec, p.unit, p.category, case when erp_can_cost() then p.cost end as cost, p.price, p.safe, p.openings, p.active from erp_products p where p.updated_at > p_since) x), 'partners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (select p.* from erp_partners p where p.updated_at > p_since) x), 'warehouses', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (select w.* from erp_warehouses w where w.updated_at > p_since) x), 'members', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (select m.* from erp_members m where m.updated_at > p_since and (m.owner_id = auth.uid() or erp_is_admin())) x)); end $function$;

CREATE OR REPLACE FUNCTION public.erp_clear_all() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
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
end $function$;


-- ---------- 5. 触发器函数 + 触发器 ----------

CREATE OR REPLACE FUNCTION public.erp_touch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$ begin new.updated_at := now(); if tg_table_name = 'erp_docs' then new.updated_by := coalesce(auth.uid(), old.updated_by); new.rev := coalesce(old.rev, 0) + 1; end if; return new; end $function$;

CREATE OR REPLACE FUNCTION public.erp_tombstone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$ begin insert into erp_tombstones(kind, id, deleted_at) values (case tg_table_name when 'erp_docs' then 'doc' else 'payment' end, old.id, now()) on conflict (kind, id) do update set deleted_at = now(); return old; end $function$;

CREATE OR REPLACE FUNCTION public.erp_docs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $function$ BEGIN IF OLD.status = 'audited' AND NEW.status = 'audited' THEN IF NEW.doc_date IS DISTINCT FROM OLD.doc_date OR NEW.partner_id IS DISTINCT FROM OLD.partner_id OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id OR NEW.to_warehouse_id IS DISTINCT FROM OLD.to_warehouse_id OR NEW.type IS DISTINCT FROM OLD.type OR NEW.no IS DISTINCT FROM OLD.no OR NEW.net_amount IS DISTINCT FROM OLD.net_amount OR NEW.tax_amount IS DISTINCT FROM OLD.tax_amount OR NEW.total_amount IS DISTINCT FROM OLD.total_amount THEN RAISE EXCEPTION '已审核单据不能修改业务字段，请先反审核'; END IF; END IF; RETURN NEW; END $function$;

CREATE OR REPLACE FUNCTION public.erp_docs_status_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public'
AS $function$ begin if new.status is distinct from old.status and coalesce(current_setting('erp.status_ok', true), '') <> 'on' then raise exception '单据状态只能通过审核 / 反审核 / 作废操作变更，不能直接修改' using errcode = '42501'; end if; return new; end $function$;

CREATE OR REPLACE FUNCTION public.erp_docs_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public'
AS $function$ begin if new.status is distinct from 'draft' then raise exception '新建单据只能是草稿，审核请走审核操作' using errcode = '42501'; end if; if new.audited_at is not null or new.audited_by is not null then raise exception '新建单据不能自带审核人和审核时间' using errcode = '42501'; end if; new.rev := 1; return new; end $function$;

CREATE OR REPLACE FUNCTION public.erp_payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public'
AS $function$ begin if new.partner_id is null then raise exception '收付款单必须指定往来单位' using errcode = '23514'; end if; if new.amount <= 0 then raise exception '收付款金额必须大于 0' using errcode = '23514'; end if; return new; end $function$;

CREATE OR REPLACE FUNCTION public.erp_products_openings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public'
AS $function$ begin if new.openings is distinct from old.openings and exists (select 1 from erp_doc_lines l join erp_docs d on d.id = l.doc_id where l.product_id = new.id and d.status = 'audited') then raise exception '商品「%」已有审核过的单据，不能直接改期初库存（会让历史库存和报表一起变）。请用库存盘点单调整。', new.name using errcode = '42501'; end if; return new; end $function$;

CREATE TRIGGER erp_docs_guard_trg BEFORE UPDATE ON erp_docs FOR EACH ROW EXECUTE FUNCTION erp_docs_guard();
CREATE TRIGGER erp_docs_insert_guard_trg BEFORE INSERT ON erp_docs FOR EACH ROW EXECUTE FUNCTION erp_docs_insert_guard();
CREATE TRIGGER erp_docs_status_guard_trg BEFORE UPDATE ON erp_docs FOR EACH ROW EXECUTE FUNCTION erp_docs_status_guard();
CREATE TRIGGER erp_tombstone_doc_trg AFTER DELETE ON erp_docs FOR EACH ROW EXECUTE FUNCTION erp_tombstone();
CREATE TRIGGER erp_touch_docs_trg BEFORE UPDATE ON erp_docs FOR EACH ROW EXECUTE FUNCTION erp_touch();
CREATE TRIGGER erp_touch_members_trg BEFORE UPDATE ON erp_members FOR EACH ROW EXECUTE FUNCTION erp_touch();
CREATE TRIGGER erp_touch_partners_trg BEFORE UPDATE ON erp_partners FOR EACH ROW EXECUTE FUNCTION erp_touch();
CREATE TRIGGER erp_payments_guard_trg BEFORE INSERT OR UPDATE ON erp_payments FOR EACH ROW EXECUTE FUNCTION erp_payments_guard();
CREATE TRIGGER erp_tombstone_payment_trg AFTER DELETE ON erp_payments FOR EACH ROW EXECUTE FUNCTION erp_tombstone();
CREATE TRIGGER erp_touch_payments_trg BEFORE UPDATE ON erp_payments FOR EACH ROW EXECUTE FUNCTION erp_touch();
CREATE TRIGGER erp_products_openings_guard_trg BEFORE UPDATE ON erp_products FOR EACH ROW EXECUTE FUNCTION erp_products_openings_guard();
CREATE TRIGGER erp_touch_products_trg BEFORE UPDATE ON erp_products FOR EACH ROW EXECUTE FUNCTION erp_touch();
CREATE TRIGGER erp_touch_warehouses_trg BEFORE UPDATE ON erp_warehouses FOR EACH ROW EXECUTE FUNCTION erp_touch();


-- ---------- 6. 启用 RLS ----------

ALTER TABLE erp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_doc_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_payments ENABLE ROW LEVEL SECURITY;
-- erp_counters / erp_tombstones 不开放客户端读写，只由 SECURITY DEFINER 函数访问


-- ---------- 7. GRANT ----------

GRANT SELECT, INSERT, UPDATE, DELETE ON erp_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_members TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_warehouses TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_products TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_partners TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_docs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_doc_lines TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON erp_payments TO authenticated;
GRANT SELECT ON erp_settings, erp_members, erp_warehouses, erp_products, erp_partners, erp_docs, erp_doc_lines, erp_payments TO anon;

-- 客户端可调用的 RPC：登录引导 / 取号 / 读商品 / 库存 / 同步在 anon 阶段可探测，
-- 但全部在函数体内二次校验 erp_role / erp_can_read，未审批一律拒绝。
GRANT EXECUTE ON FUNCTION public.erp_bootstrap(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_role() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_is_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_can_read() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_can_write() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_can_cost() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_can_doc(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_list_products() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_save_doc(jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_next_no(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_audit_doc(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_unaudit_doc(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_void_doc(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_delete_doc(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_stock_of(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_sync(timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_sync_counters() TO authenticated;
GRANT EXECUTE ON FUNCTION public.erp_clear_all() TO authenticated;
-- 触发器函数与工具函数保持 PUBLIC（由数据库内部调用，非客户端入口）


-- ---------- 8. RLS POLICY ----------

CREATE POLICY erp_shared_read ON erp_settings FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_shared_write ON erp_settings FOR ALL TO authenticated USING (erp_is_admin()) WITH CHECK (erp_is_admin());

CREATE POLICY erp_members_read ON erp_members FOR SELECT TO authenticated USING (owner_id = auth.uid() OR erp_is_admin());
CREATE POLICY erp_members_admin ON erp_members FOR ALL TO authenticated USING (erp_is_admin()) WITH CHECK (erp_is_admin());

CREATE POLICY erp_shared_read ON erp_warehouses FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_shared_write ON erp_warehouses FOR ALL TO authenticated USING (erp_is_admin()) WITH CHECK (erp_is_admin());

CREATE POLICY erp_shared_read ON erp_products FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_shared_write ON erp_products FOR ALL TO authenticated USING (erp_is_admin()) WITH CHECK (erp_is_admin());

CREATE POLICY erp_shared_read ON erp_partners FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_shared_write ON erp_partners FOR ALL TO authenticated USING (erp_is_admin()) WITH CHECK (erp_is_admin());

CREATE POLICY erp_docs_read ON erp_docs FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_docs_insert ON erp_docs FOR INSERT TO authenticated WITH CHECK (erp_can_doc(type));
CREATE POLICY erp_docs_update ON erp_docs FOR UPDATE TO authenticated USING (erp_can_doc(type) AND (status <> 'void' OR erp_is_admin())) WITH CHECK (erp_can_doc(type));
CREATE POLICY erp_docs_delete ON erp_docs FOR DELETE TO authenticated USING (erp_can_doc(type) AND (status = 'draft' OR erp_is_admin()));

CREATE POLICY erp_lines_read ON erp_doc_lines FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_lines_write ON erp_doc_lines FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM erp_docs d WHERE d.id = erp_doc_lines.doc_id AND erp_can_doc(d.type) AND d.status <> 'audited'))
  WITH CHECK (EXISTS (SELECT 1 FROM erp_docs d WHERE d.id = erp_doc_lines.doc_id AND erp_can_doc(d.type) AND d.status <> 'audited'));

CREATE POLICY erp_shared_read ON erp_payments FOR SELECT TO authenticated USING (erp_can_read());
CREATE POLICY erp_pay_write ON erp_payments FOR ALL TO authenticated
  USING (erp_role() = ANY (ARRAY['admin','finance']))
  WITH CHECK (erp_role() = ANY (ARRAY['admin','finance']));

-- 注意：命令为 PostgreSQL，exec_sql 需逐条喂；本文件里分号后的每段即一条可独立执行的语句。


-- ---------- 9. 种子数据 ----------

INSERT INTO erp_settings (id, company, short_name, tax_no, period_start, tax_rate, currency)
VALUES (1, '新公司', '新公司', '', '2026-01-01', 0.13, '人民币')
ON CONFLICT (id) DO NOTHING;

-- 首个手机号登录者会自动成为管理员（erp_bootstrap），无需预置成员。

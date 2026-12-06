import { Fragment, useEffect, useState } from 'react';
import AsyncState from './AsyncState';
import { apiJson } from './api';
import { usd } from '../lib/money';

interface CostCell {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cache_read_tokens: number;
  quantity: number;
  cost_micros: number;
}

interface SourceSplit {
  builtin: CostCell;
  org_own: CostCell;
}

interface CostsResponse {
  totals: SourceSplit;
  by_project: Array<{ project: string } & SourceSplit>;
  by_day: Array<{ day: string } & SourceSplit>;
  by_model: Array<{ project: string; model: string } & SourceSplit>;
  by_feature: Array<{ feature: string } & SourceSplit>;
  budgets: BudgetRow[];
}

// Budget watermark (W5-3): today's UTC builtin spend per budgeted
// assignment vs its daily budget. Rows without a configured budget are
// omitted server-side.
interface BudgetRow {
  project: string;
  assignment_id: string;
  alias: string | null;
  role: string;
  model: string;
  spent_micros: number;
  daily_budget_micros: number;
  percent: number | null;
  /** UTC day of the budget window (00:00–24:00 UTC). */
  day: string;
}

// M3 F3.3: org-dimension facet — the same cost ledger grouped by the three
// attribution axes. Task is the default because it is the finest axis and the
// one the org runner actually stamps today.
type OrgDimension = 'position' | 'department' | 'task';

interface OrgCostRow {
  key: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
}

interface OrgCostsResponse {
  group_by: OrgDimension;
  window: { from?: string; to?: string } | null;
  rows: OrgCostRow[];
  totals: Omit<OrgCostRow, 'key'>;
}

const ORG_DIMENSIONS: Array<{ key: OrgDimension; label: string }> = [
  { key: 'task', label: '按任务' },
  { key: 'position', label: '按岗位' },
  { key: 'department', label: '按部门' },
];

function OrgCosts({ query }: { query: string }) {
  const [groupBy, setGroupBy] = useState<OrgDimension>('task');
  const [data, setData] = useState<OrgCostsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
    qs.set('group_by', groupBy);
    apiJson<OrgCostsResponse>(`/api/admin/costs/org?${qs.toString()}`)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((thrown) => {
        if (!cancelled) setError(thrown instanceof Error ? thrown.message : String(thrown));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [groupBy, query, attempt]);

  return (
    <section>
      <div className="toolbar">
        <h2>按组织维度</h2>
        <div className="filters">
          {ORG_DIMENSIONS.map((d) => (
            <button
              key={d.key}
              className={`btn ${groupBy === d.key ? 'btn--primary' : ''}`}
              onClick={() => setGroupBy(d.key)}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>
      {loading && !data && <AsyncState loading />}
      {error && <AsyncState error={error} onRetry={() => setAttempt((a) => a + 1)} />}
      {data && (
        <table>
          <thead>
            <tr>
              <th>{groupBy === 'task' ? '任务' : groupBy === 'position' ? '岗位' : '部门'}</th>
              <th>调用次数</th>
              <th>输入 tokens</th>
              <th>输出 tokens</th>
              <th>成本 (USD)</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={5}>暂无带组织归因的用量。未标注岗位/部门/任务的调用不计入本表。</td>
              </tr>
            )}
            {data.rows.map((row) => (
              <tr key={row.key}>
                <td>
                  <code>{row.key}</code>
                  {groupBy === 'task' && (
                    <a
                      className="btn"
                      style={{ marginLeft: '0.5rem' }}
                      href={`/api/admin/costs/task/${encodeURIComponent(row.key)}/usage.csv`}
                      download
                    >
                      导出明细
                    </a>
                  )}
                </td>
                <td>{row.calls}</td>
                <td>{row.input_tokens}</td>
                <td>{row.output_tokens}</td>
                <td>{usd(row.cost_micros)}</td>
              </tr>
            ))}
          </tbody>
          {data.rows.length > 0 && (
            <tfoot>
              <tr>
                <td>合计</td>
                <td>{data.totals.calls}</td>
                <td>{data.totals.input_tokens}</td>
                <td>{data.totals.output_tokens}</td>
                <td>{usd(data.totals.cost_micros)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      )}
    </section>
  );
}

const DAY_MS = 86_400_000;

// Time-range presets (W2-6). "全部" keeps the original unfiltered view;
// the others send an inclusive from/to window as query params.
const RANGES = [
  { key: 'all', label: '全部', days: null },
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 },
] as const;

type RangeKey = (typeof RANGES)[number]['key'];

function windowQuery(range: RangeKey): string {
  const preset = RANGES.find((r) => r.key === range);
  if (!preset?.days) return '';
  const from = new Date(Date.now() - (preset.days - 1) * DAY_MS);
  from.setUTCHours(0, 0, 0, 0);
  const params = new URLSearchParams({
    from: from.toISOString(),
    to: new Date().toISOString(),
  });
  return `?${params.toString()}`;
}

function watermarkColor(percent: number | null): string {
  if (percent === null) return 'var(--warn, #b45309)';
  if (percent >= 100) return 'var(--bad, #b91c1c)';
  if (percent >= 80) return 'var(--warn, #b45309)';
  return 'inherit';
}

function BudgetWatermark({ row }: { row: BudgetRow }) {
  if (row.percent === null) {
    return <span style={{ color: watermarkColor(null) }}>超限（零预算）</span>;
  }
  return (
    <span style={{ color: watermarkColor(row.percent) }}>
      {row.percent.toFixed(2)}%（{usd(row.spent_micros)} /{' '}
      {usd(row.daily_budget_micros)}）
    </span>
  );
}

function Row({ split }: { split: SourceSplit }) {
  return (
    <>
      <td>{split.builtin.calls}</td>
      <td>{split.builtin.input_tokens}</td>
      <td>{split.builtin.output_tokens}</td>
      <td>{split.builtin.reasoning_tokens}</td>
      <td>{split.builtin.cache_read_tokens}</td>
      <td>{usd(split.builtin.cost_micros)}</td>
      <td>{split.org_own.calls}</td>
      <td>{split.org_own.input_tokens + split.org_own.output_tokens}</td>
    </>
  );
}

export default function Costs() {
  const [data, setData] = useState<CostsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [range, setRange] = useState<RangeKey>('all');
  const [attempt, setAttempt] = useState(0);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // Custom date range (branch m7-wrapup): overrides the preset when set.
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    const qs = customRange
      ? `?from=${encodeURIComponent(customRange.from)}&to=${encodeURIComponent(customRange.to)}`
      : windowQuery(range);
    apiJson<CostsResponse>(`/api/admin/costs${qs}`)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((thrown) => {
        if (!cancelled) {
          setLoadError(thrown instanceof Error ? thrown.message : String(thrown));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, attempt, customRange]);

  const applyCustom = () => {
    if (!from && !to) {
      setCustomRange(null);
      setRange('all');
      return;
    }
    setCustomRange({ from, to });
    setAttempt((a) => a + 1);
  };

  const clearCustom = () => {
    setFrom('');
    setTo('');
    setCustomRange(null);
    setRange('all');
    setAttempt((a) => a + 1);
  };

  if (loading && !data) return <AsyncState loading />;
  if (loadError) return <AsyncState error={loadError} onRetry={() => setAttempt((a) => a + 1)} />;
  if (!data) return <AsyncState empty emptyText="暂无用量数据。" />;

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      <div className="toolbar">
        <div className="filters">
          {RANGES.map((r) => (
            <button
              key={r.key}
              className={`btn ${range === r.key && !customRange ? 'btn--primary' : ''}`}
              onClick={() => {
                setRange(r.key);
                setCustomRange(null);
              }}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="filters">
          <input
            type="date"
            aria-label="开始日期"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <input
            type="date"
            aria-label="结束日期"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <button className="btn btn--primary" onClick={applyCustom}>
            查询
          </button>
          <button className="btn btn--ghost" onClick={clearCustom}>
            清除
          </button>
        </div>
        {loading && <p className="dim">刷新中…</p>}
      </div>

      <section>
        <h2>总计</h2>
        <table>
          <thead>
            <tr>
              <th>来源</th>
              <th>调用次数</th>
              <th>输入 tokens</th>
              <th>输出 tokens</th>
              <th>推理 tokens</th>
              <th>缓存读取 tokens</th>
              <th>成本 (USD)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>builtin（hub 分配）</td>
              <td>{data.totals.builtin.calls}</td>
              <td>{data.totals.builtin.input_tokens}</td>
              <td>{data.totals.builtin.output_tokens}</td>
              <td>{data.totals.builtin.reasoning_tokens}</td>
              <td>{data.totals.builtin.cache_read_tokens}</td>
              <td>{usd(data.totals.builtin.cost_micros)}</td>
            </tr>
            <tr>
              <td>org_own（组织自持 key）</td>
              <td>{data.totals.org_own.calls}</td>
              <td>{data.totals.org_own.input_tokens}</td>
              <td>{data.totals.org_own.output_tokens}</td>
              <td>{data.totals.org_own.reasoning_tokens}</td>
              <td>{data.totals.org_own.cache_read_tokens}</td>
              <td>—（用户自付）</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2>按天</h2>
        <table>
          <thead>
            <tr>
              <th>日期</th>
              <th>builtin 调用</th>
              <th>builtin 输入</th>
              <th>builtin 输出</th>
              <th>builtin 推理</th>
              <th>builtin 缓存读</th>
              <th>builtin 成本</th>
              <th>org_own 调用</th>
              <th>org_own tokens</th>
            </tr>
          </thead>
          <tbody>
            {data.by_day.length === 0 && (
              <tr>
                <td colSpan={9}>暂无用量上报</td>
              </tr>
            )}
            {data.by_day.map((row) => (
              <tr key={row.day}>
                <td>{row.day}</td>
                <Row split={row} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2>按调用面</h2>
        <table>
          <thead>
            <tr>
              <th>调用面</th>
              <th>builtin 调用</th>
              <th>builtin 输入</th>
              <th>builtin 输出</th>
              <th>builtin 推理</th>
              <th>builtin 缓存读</th>
              <th>builtin 成本</th>
              <th>org_own 调用</th>
              <th>org_own tokens</th>
            </tr>
          </thead>
          <tbody>
            {data.by_feature.length === 0 && (
              <tr>
                <td colSpan={9}>暂无用量上报</td>
              </tr>
            )}
            {data.by_feature.map((row) => (
              <tr key={row.feature}>
                <td className="mono">{row.feature}</td>
                <Row split={row} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2>按项目</h2>
        <table>
          <thead>
            <tr>
              <th>项目</th>
              <th>builtin 调用</th>
              <th>builtin 输入</th>
              <th>builtin 输出</th>
              <th>builtin 推理</th>
              <th>builtin 缓存读</th>
              <th>builtin 成本</th>
              <th>org_own 调用</th>
              <th>org_own tokens</th>
            </tr>
          </thead>
          <tbody>
            {data.by_project.length === 0 && (
              <tr>
                <td colSpan={9}>暂无用量上报</td>
              </tr>
            )}
            {data.by_project.map((row) => (
              <tr key={row.project}>
                <td>{row.project}</td>
                <Row split={row} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2>预算水位（UTC {data.budgets[0]?.day ?? new Date().toISOString().slice(0, 10)}，00:00–24:00）</h2>
        <table>
          <thead>
            <tr>
              <th>项目</th>
              <th>别名</th>
              <th>角色</th>
              <th>模型</th>
              <th>已用（今日）</th>
              <th>日预算</th>
              <th>水位</th>
            </tr>
          </thead>
          <tbody>
            {data.budgets.length === 0 && (
              <tr>
                <td colSpan={7}>暂无配置日预算的分配</td>
              </tr>
            )}
            {data.budgets.map((row) => {
              const over = row.percent === null || row.percent >= 100;
              return (
                <Fragment key={row.assignment_id}>
                  <tr>
                    <td>{row.project}</td>
                    <td>{row.alias ?? '—'}</td>
                    <td>{row.role}</td>
                    <td>{row.model}</td>
                    <td>{usd(row.spent_micros)}</td>
                    <td>{usd(row.daily_budget_micros)}</td>
                    <td>
                      <BudgetWatermark row={row} />
                    </td>
                  </tr>
                  {over && (
                    <tr className="budget-locate">
                      <td colSpan={7}>
                        超限定位：项目 <code>{row.project}</code> · 分配{' '}
                        <code>{row.assignment_id}</code> · 别名{' '}
                        <code>{row.alias ?? '—'}</code> · 角色 <code>{row.role}</code> · 模型{' '}
                        <code>{row.model}</code> · 窗口 UTC <code>{row.day}</code> 00:00–24:00
                        {row.percent === null
                          ? '（零预算分配，任何 builtin 花费都会超限）'
                          : `（已用 ${usd(row.spent_micros)}，预算 ${usd(row.daily_budget_micros)}）`}
                        {' '}· 预算只覆盖 hub builtin 调用，不含产品侧 BYOK key
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2>按模型</h2>
        <table>
          <thead>
            <tr>
              <th>项目</th>
              <th>模型</th>
              <th>builtin 调用</th>
              <th>builtin 输入</th>
              <th>builtin 输出</th>
              <th>builtin 推理</th>
              <th>builtin 缓存读</th>
              <th>builtin 成本</th>
              <th>org_own 调用</th>
              <th>org_own tokens</th>
            </tr>
          </thead>
          <tbody>
            {data.by_model.length === 0 && (
              <tr>
                <td colSpan={10}>暂无用量上报</td>
              </tr>
            )}
            {data.by_model.map((row) => (
              <tr key={`${row.project}/${row.model}`}>
                <td>{row.project}</td>
                <td>{row.model}</td>
                <Row split={row} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <OrgCosts query={customRange ? qsForWindow(customRange) : windowQuery(range)} />
    </div>
  );
}

function qsForWindow(w: { from: string; to: string }): string {
  return `?from=${encodeURIComponent(w.from)}&to=${encodeURIComponent(w.to)}`;
}

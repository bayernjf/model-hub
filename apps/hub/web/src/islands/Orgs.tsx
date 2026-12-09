import { Fragment, useCallback, useEffect, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import AsyncState from './AsyncState';
import { ApiError, apiJson, errorText } from './api';

/** The "已写入" note stays up briefly after a save lands. */
function isJustSaved(at: number | undefined): boolean {
  return at !== undefined && Date.now() - at < 4000;
}

interface OrgRow {
  id: string;
  slug: string;
  kind: 'personal' | 'enterprise';
  display_name: string | null;
  enabled: boolean;
  created_at: string;
  members: number;
  allowed_products: number;
  total_products: number;
}

interface ProductAccessRow {
  project_id: string;
  slug: string;
  display_name: string;
  enabled: boolean;
}

interface MemberRow {
  membership: { id: string; user_id: string; role: string; created_at: string };
  user: { id: string; email: string; status: string } | null;
}

interface OrgDetail {
  org: OrgRow;
  members: MemberRow[];
  product_access: ProductAccessRow[];
}

export default function Orgs() {
  const [orgs, setOrgs] = useState<OrgRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, OrgDetail>>({});
  // Unsaved checkbox state, keyed by org. Only written to the server on save.
  const [drafts, setDrafts] = useState<Record<string, Set<string>>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiJson<{ orgs: OrgRow[] }>('/api/admin/orgs');
      setOrgs(
        [...res.orgs].sort((a, b) => {
          // The default org is the one everything already belongs to; keep it
          // on top so its six grants are one click away.
          if (a.slug === 'default') return -1;
          if (b.slug === 'default') return 1;
          return a.slug.localeCompare(b.slug);
        }),
      );
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (orgId: string) => {
    if (expanded === orgId) {
      setExpanded(null);
      return;
    }
    setExpanded(orgId);
    setActionError(null);
    if (details[orgId]) return;
    try {
      const d = await apiJson<OrgDetail>(`/api/admin/orgs/${orgId}`);
      setDetails((prev) => ({ ...prev, [orgId]: d }));
      setDrafts((prev) => ({
        ...prev,
        [orgId]: new Set(d.product_access.filter((p) => p.enabled).map((p) => p.project_id)),
      }));
    } catch (err) {
      setActionError(errorText(err));
    }
  };

  const toggleProduct = (orgId: string, projectId: string) => {
    setDrafts((prev) => {
      const next = new Set(prev[orgId] ?? []);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return { ...prev, [orgId]: next };
    });
  };

  const dirty = (detail: OrgDetail): boolean => {
    const draft = drafts[detail.org.id];
    if (!draft) return false;
    const saved = new Set(detail.product_access.filter((p) => p.enabled).map((p) => p.project_id));
    if (saved.size !== draft.size) return true;
    for (const id of draft) if (!saved.has(id)) return true;
    return false;
  };

  const save = async (detail: OrgDetail) => {
    const orgId = detail.org.id;
    const draft = drafts[orgId] ?? new Set<string>();
    setSaving(orgId);
    setActionError(null);
    try {
      // The endpoint replaces the whole set, so the body is the checkbox state
      // as-is rather than a diff.
      await apiJson<{ allowed_products: string[] }>(
        `/api/admin/orgs/${orgId}/product-access`,
        {
          method: 'PUT',
          body: JSON.stringify({ project_ids: [...draft] }),
        },
      );
      const fresh = await apiJson<OrgDetail>(`/api/admin/orgs/${orgId}`);
      setDetails((prev) => ({ ...prev, [orgId]: fresh }));
      setDrafts((prev) => ({
        ...prev,
        [orgId]: new Set(fresh.product_access.filter((p) => p.enabled).map((p) => p.project_id)),
      }));
      setSavedAt((prev) => ({ ...prev, [orgId]: Date.now() }));
      await load();
    } catch (err) {
      setActionError(
        err instanceof ApiError && err.status === 403
          ? '需要 owner 权限才能修改产品授权'
          : errorText(err),
      );
    } finally {
      setSaving(null);
    }
  };

  if (loading) return <AsyncState loading loadingText="正在读取组织…" />;
  if (loadError) {
    return <AsyncState error={loadError} onRetry={() => void load()} />;
  }

  return (
    <div className="stack">
      <p className="dim hint">
        企业的产品授权决定该组织成员登录后能进入哪些产品（写进 token 的 <code>aud</code>）。
        撤销授权不会立刻踢掉已签发的 access token，最长还有 15 分钟有效期。
      </p>

      {actionError && (
        <div className="error" role="alert">
          {actionError}
        </div>
      )}

      <div className="panel panel--scroll">
        <table className="identity-table identity-table--orgs">
          <thead>
            <tr>
              <th>Slug</th>
              <th>名称</th>
              <th>类型</th>
              <th>成员</th>
              <th>已授权</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {orgs.map((o) => (
              <Fragment key={o.id}>
                <tr className="row-click" onClick={() => void open(o.id)}>
                  <td className="mono">{o.slug}</td>
                  <td>{o.display_name ?? <span className="dim">—</span>}</td>
                  <td>{o.kind === 'personal' ? '个人' : '企业'}</td>
                  <td className="mono dim">{o.members}</td>
                  <td>
                    <span className={`tag tag--${o.allowed_products > 0 ? 'ok' : 'warn'}`}>
                      {o.allowed_products} / {o.total_products}
                    </span>
                  </td>
                  <td>
                    <button className="btn btn--ghost">
                      {expanded === o.id ? '收起' : '管理授权'}
                    </button>
                  </td>
                </tr>
                {expanded === o.id && (
                  <tr>
                    <td colSpan={6}>
                      <OrgDetailPanel
                        detail={details[o.id]}
                        draft={drafts[o.id]}
                        dirty={details[o.id] ? dirty(details[o.id] as OrgDetail) : false}
                        saving={saving === o.id}
                        justSaved={isJustSaved(savedAt[o.id])}
                        onToggle={(projectId) => toggleProduct(o.id, projectId)}
                        onSave={() => {
                          const d = details[o.id];
                          if (d) void save(d);
                        }}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OrgDetailPanel({
  detail,
  draft,
  dirty,
  saving,
  justSaved,
  onToggle,
  onSave,
}: {
  detail: OrgDetail | undefined;
  draft: Set<string> | undefined;
  dirty: boolean;
  saving: boolean;
  justSaved: boolean;
  onToggle: (projectId: string) => void;
  onSave: () => void;
}) {
  if (!detail || !draft) {
    return (
      <div className="section-body">
        <Loader2 size={14} className="spin" /> 正在读取授权…
      </div>
    );
  }

  const products = [...detail.product_access].sort((a, b) => a.slug.localeCompare(b.slug));

  return (
    <div className="section-body">
      <div className="section-title">
        产品授权
        <span className="dim">
          （已选 {draft.size} / {products.length}）
        </span>
        <button
          className="btn btn--primary"
          disabled={saving || !dirty}
          onClick={onSave}
        >
          {saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
          {dirty ? '保存授权' : '已保存'}
        </button>
        {!dirty && justSaved && <span className="ok-text">已写入</span>}
      </div>

      <div className="product-grid">
        {products.map((p) => (
          <label key={p.project_id} className="product-check">
            <input
              type="checkbox"
              checked={draft.has(p.project_id)}
              onChange={() => onToggle(p.project_id)}
            />
            <span className="mono">{p.slug}</span>
            {p.display_name !== p.slug && (
              <span className="dim">{p.display_name}</span>
            )}
          </label>
        ))}
      </div>

      <div className="section-title">
        成员 <span className="dim">（{detail.members.length}）</span>
      </div>
      {detail.members.length === 0 ? (
        <span className="dim">该组织还没有成员</span>
      ) : (
        <div className="member-list">
          {detail.members.map((m) => (
            <div className="member-item" key={m.membership.id}>
              <span className="mono">{m.user?.email ?? m.membership.user_id}</span>
              <span className="dim">{m.membership.role}</span>
              {m.user?.status === 'disabled' && (
                <span className="tag tag--fail">已停用</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

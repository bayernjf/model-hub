import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, Loader2, LogOut, Search } from 'lucide-react';
import AsyncState from './AsyncState';
import { ApiError, apiJson, errorText } from './api';

interface OrgRef {
  id: string;
  slug: string;
  kind: 'personal' | 'enterprise';
  role: string;
}

interface UserRow {
  id: string;
  email: string;
  kind: 'personal' | 'enterprise';
  status: 'active' | 'disabled';
  display_name: string | null;
  created_at: string;
  updated_at: string;
  orgs: OrgRef[];
}

interface SessionRow {
  id: string;
  user_id: string;
  org_id: string;
  client_id: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
}

interface UserDetail {
  user: UserRow;
  orgs: Array<{ membership: { role: string }; org: OrgRef | null }>;
  sessions: SessionRow[];
}

/** Local time in the operator's zone; the API stores UTC ISO strings. */
function fmt(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function Users() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, UserDetail>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiJson<{ users: UserRow[] }>('/api/admin/users');
      // Newest first: the console is opened right after someone reports a
      // problem, and that account is almost always the one just created.
      const sorted = [...res.users].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      );
      setUsers(sorted);
    } catch (err) {
      setLoadError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.email.toLowerCase().includes(q) ||
        u.orgs.some((o) => o.slug.toLowerCase().includes(q)),
    );
  }, [users, query]);

  const toggleExpand = async (userId: string) => {
    const next = new Set(expanded);
    if (next.has(userId)) {
      next.delete(userId);
      setExpanded(next);
      return;
    }
    next.add(userId);
    setExpanded(next);
    if (details[userId]) return;
    try {
      const d = await apiJson<UserDetail>(`/api/admin/users/${userId}`);
      setDetails((prev) => ({ ...prev, [userId]: d }));
    } catch (err) {
      setActionError(errorText(err));
    }
  };

  const setStatus = async (userId: string, status: 'active' | 'disabled') => {
    setBusy(userId);
    setActionError(null);
    try {
      await apiJson<{ user: UserRow }>(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      // A disable also revokes every session, so the cached detail is stale.
      setDetails((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
      await load();
    } catch (err) {
      setActionError(
        err instanceof ApiError && err.status === 403
          ? '需要 owner 权限才能停用账号'
          : errorText(err),
      );
    } finally {
      setBusy(null);
    }
  };

  const revokeSessions = async (userId: string) => {
    setBusy(userId);
    setActionError(null);
    try {
      const res = await apiJson<{ revoked: number }>(
        `/api/admin/users/${userId}/sessions`,
        { method: 'DELETE' },
      );
      setDetails((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
      if (expanded.has(userId)) {
        const d = await apiJson<UserDetail>(`/api/admin/users/${userId}`);
        setDetails((prev) => ({ ...prev, [userId]: d }));
      }
      if (res.revoked === 0) setActionError('该账号本来就没有活跃会话');
    } catch (err) {
      setActionError(
        err instanceof ApiError && err.status === 403
          ? '需要 owner 权限才能下线会话'
          : errorText(err),
      );
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <AsyncState loading loadingText="正在读取账号…" />;
  if (loadError) {
    return <AsyncState error={loadError} onRetry={() => void load()} />;
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <label className="field field--inline">
          <Search size={14} className="dim" />
          <input
            value={query}
            placeholder="按邮箱或组织 slug 过滤"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <span className="dim">
          共 {users.length} 个账号
          {query.trim() ? `，匹配 ${visible.length}` : ''}
        </span>
      </div>

      {actionError && (
        <div className="error" role="alert">
          {actionError}
        </div>
      )}

      {users.length === 0 ? (
        <AsyncState
          empty
          emptyText="还没有任何账号。任意产品发起注册后，这里就会出现。"
        />
      ) : (
        <div className="panel panel--scroll">
          <table className="identity-table identity-table--users">
            <thead>
              <tr>
                <th>邮箱</th>
                <th>类型</th>
                <th>状态</th>
                <th>所属组织</th>
                <th>注册时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((u) => (
                <Fragment key={u.id}>
                  <tr className="row-click" onClick={() => void toggleExpand(u.id)}>
                    <td className="mono">{u.email}</td>
                    <td>{u.kind === 'personal' ? '个人' : '企业'}</td>
                    <td>
                      <span className={`tag tag--${u.status === 'active' ? 'ok' : 'fail'}`}>
                        {u.status === 'active' ? '正常' : '已停用'}
                      </span>
                    </td>
                    <td>
                      {u.orgs.length === 0 && <span className="dim">—</span>}
                      {u.orgs.map((o) => (
                        <span key={o.id} className="mono org-chip">
                          {o.slug}
                          <span className="dim"> · {o.role}</span>
                        </span>
                      ))}
                    </td>
                    <td className="dim">{fmt(u.created_at)}</td>
                    <td>
                      <button
                        className={`btn ${u.status === 'active' ? 'btn--danger' : ''}`}
                        disabled={busy === u.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void setStatus(u.id, u.status === 'active' ? 'disabled' : 'active');
                        }}
                      >
                        {busy === u.id ? (
                          <Loader2 size={13} className="spin" />
                        ) : u.status === 'active' ? (
                          <Ban size={13} />
                        ) : (
                          <CheckCircle2 size={13} />
                        )}
                        {u.status === 'active' ? '停用' : '恢复'}
                      </button>
                    </td>
                  </tr>
                  {expanded.has(u.id) && (
                    <tr>
                      <td colSpan={6}>
                        <SessionList
                          detail={details[u.id]}
                          busy={busy === u.id}
                          onRevoke={() => void revokeSessions(u.id)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SessionList({
  detail,
  busy,
  onRevoke,
}: {
  detail: UserDetail | undefined;
  busy: boolean;
  onRevoke: () => void;
}) {
  if (!detail) {
    return (
      <div className="section-body">
        <Loader2 size={14} className="spin" /> 正在读取会话…
      </div>
    );
  }

  const active = detail.sessions.filter((s) => s.revoked_at === null);

  return (
    <div className="section-body">
      <div className="section-title">
        活跃会话 <span className="dim">（{active.length}）</span>
        <button
          className="btn btn--ghost"
          disabled={busy || active.length === 0}
          onClick={onRevoke}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <LogOut size={13} />}
          全部下线
        </button>
      </div>
      {active.length === 0 ? (
        <span className="dim">没有活跃会话</span>
      ) : (
        <div className="session-list">
          {active.map((s) => (
            <div className="session-item" key={s.id}>
              <span className="mono">{s.client_id ?? '（未知客户端）'}</span>
              <span className="dim">{s.ip ?? '—'}</span>
              <span className="dim">最近使用 {fmt(s.last_used_at)}</span>
              <span className="dim">到期 {fmt(s.expires_at)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

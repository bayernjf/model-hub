import { Fragment, useCallback, useEffect, useState } from 'react';
import {
  Copy,
  KeyRound,
  Loader2,
  Plus,
} from 'lucide-react';
import AsyncState from './AsyncState';
import { apiFetch, apiJson, errorText } from './api';

interface Project {
  id: string;
  slug: string;
  display_name: string;
  enabled: boolean;
  /** SSO 回调白名单；空数组表示这个产品还不能走授权码流程。 */
  allowed_redirect_uris: string[];
}

interface ProjectDetail extends Project {
  tokens: TokenView[];
}

interface TokenView {
  id: string;
  token_hint: string | null;
  enabled: boolean;
  created_at: string;
  last_used_at: string | null;
}

export default function Projects() {
  const [projects, setProjects] = useState<ProjectDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [plainToken, setPlainToken] = useState<string | null>(null);

  const load = useCallback(async () => {

    setLoading(true);

    setLoadError(null);
    try {
      // The list endpoint returns summary rows; fetch details for tokens.
      const list = await apiJson<{ projects: Project[] }>(
        '/api/admin/projects',
      );
      const details = await Promise.all(
        list.projects.map(async (p) => {
          const d = await apiJson<{ project: ProjectDetail }>(
            `/api/admin/projects/${p.id}`,
          );
          return d.project;
        }),
      );
      setProjects(details);

    } catch (err) {
      setLoadError(errorText(err));

    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const rotateToken = useCallback(
    async (projectId: string) => {
      setBusy(projectId);
      setActionError(null);
      try {
        const res = await apiFetch(
          `/api/admin/projects/${projectId}/rotate-token`,
          { method: 'POST' },
        );
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          setActionError(data.error?.message ?? `签发失败（HTTP ${res.status}）`);
          return;
        }
        const data = (await res.json().catch(() => null)) as { token?: string } | null;
        if (!data?.token) {
          setActionError('签发响应缺少 token');
          return;
        }
        setPlainToken(data.token);
        await load();
      } catch {
        // Previously a thrown fetch skipped both the error message and the
        // busy reset, so the row button stayed disabled with no feedback.
        setActionError('网络异常：Token 未签发，请重试。');
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const setTokenEnabled = useCallback(
    async (tokenId: string, enabled: boolean) => {
      setBusy(tokenId);
      setActionError(null);
      try {
        const res = await apiFetch(`/api/admin/projects/tokens/${tokenId}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          setActionError(
            data.error?.message ?? `Token ${enabled ? '启用' : '停用'}失败（HTTP ${res.status}）`,
          );
        }
        await load();
      } catch {
        setActionError('网络异常：Token 状态未保存。');
      } finally {
        setBusy(null);
      }
    },
    [load],
  );


  if (loading) {
    return <AsyncState loading />;
  }
  if (loadError) {
    return <AsyncState error={loadError} onRetry={() => void load()} />;
  }
  if (projects.length === 0) {
    return <AsyncState empty emptyText="暂无项目：请先创建一个项目。" />;
  }


  return (
    <div className="stack">
      <div className="toolbar">
        <button className="btn btn--primary" onClick={() => setShowForm(true)}>
          <Plus size={14} /> 新建项目
        </button>
      </div>

      {actionError && <div className="error" role="alert">{actionError}</div>}

      {showForm && (
        <NewProjectForm
          onCancel={() => setShowForm(false)}
          onCreated={() => {
            setShowForm(false);
            void load();
          }}
        />
      )}

      {plainToken && (
        <div className="drawer-backdrop">
          <div className="panel token-modal">
            <h3>项目 Token（仅显示一次）</h3>
            <p className="dim">
              请立即复制并保存到项目的 <code>MODEL_HUB_TOKEN</code>。关闭后无法再次查看。
            </p>
            <pre className="token-plain">{plainToken}</pre>
            <div className="form-actions">
              <button
                className="btn"
                onClick={() => {
                  void navigator.clipboard.writeText(plainToken);
                }}
              >
                <Copy size={14} /> 复制
              </button>
              <button
                className="btn btn--primary"
                onClick={() => setPlainToken(null)}
              >
                我已保存
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Slug</th>
              <th>名称</th>
              <th>状态</th>
              <th>Tokens</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <Fragment key={p.id}>
                <tr
                  className="project-row"
                  onClick={() => toggleExpand(p.id)}
                >
                  <td className="mono">{p.slug}</td>
                  <td>{p.display_name}</td>
                  <td>
                    <span className={`tag tag--${p.enabled ? 'ok' : 'fail'}`}>
                      {p.enabled ? '启用' : '停用'}
                    </span>
                  </td>
                  <td className="mono dim">{p.tokens.length}</td>
                  <td>
                    <button
                      className="btn"
                      disabled={busy === p.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        void rotateToken(p.id);
                      }}
                    >
                      {busy === p.id ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <KeyRound size={13} />
                      )}
                      签发 Token
                    </button>
                  </td>
                </tr>
                {expanded.has(p.id) && (
                  <tr>
                    <td colSpan={5}>
                      <RedirectUris project={p} onSaved={load} />
                      <div className="token-list">
                        {p.tokens.length === 0 && (
                          <span className="dim">暂无 Token</span>
                        )}
                        {p.tokens.map((t) => (
                          <div className="token-item" key={t.id}>
                            <span className="mono">{t.token_hint}</span>
                            <span className="dim">
                              {t.last_used_at ?? '从未使用'}
                            </span>
                            <button
                              className="btn btn--ghost"
                              disabled={busy === t.id}
                              onClick={() =>
                                void setTokenEnabled(t.id, !t.enabled)
                              }
                            >
                              {t.enabled ? '停用' : '启用'}
                            </button>
                          </div>
                        ))}
                      </div>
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

// SSO 回调白名单：hub 只接受登记过的 redirect_uri，未登记的产品在
// authorize 一步直接 400。以前只能打 API，现在管理台可改。
function RedirectUris({
  project,
  onSaved,
}: {
  project: Project;
  onSaved: () => Promise<void> | void;
}) {
  const [draft, setDraft] = useState(project.allowed_redirect_uris.join('\n'));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const dirty = draft !== project.allowed_redirect_uris.join('\n');

  const submit = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    const uris = draft
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    try {
      const res = await apiFetch(`/api/admin/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ allowed_redirect_uris: uris }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        // The server validates each entry and names the offending one, so a
        // rejection here is the useful message rather than a generic failure.
        setError(data.error?.message ?? `保存失败（HTTP ${res.status}）`);
        return;
      }
      setSaved(true);
      await onSaved();
    } catch {
      setError('网络异常：白名单未保存。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="redirect-uris">
      <div className="redirect-uris__head">
        <strong>SSO 回调白名单</strong>
        <span className="dim">
          每行一条；支持 <code>http://127.0.0.1:*/callback</code> 这类回环通配
        </span>
      </div>
      <textarea
        className="mono"
        rows={Math.min(Math.max(project.allowed_redirect_uris.length + 1, 2), 5)}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setSaved(false);
        }}
        placeholder="http://127.0.0.1:*/auth/model-hub/callback"
        aria-label={`${project.slug} 的 SSO 回调白名单`}
      />
      <div className="form-actions">
        <button
          className="btn btn--primary"
          disabled={saving || !dirty}
          onClick={() => void submit()}
        >
          {saving && <Loader2 size={13} className="spin" />} 保存白名单
        </button>
        {saved && !dirty && <span className="dim">已保存</span>}
        {project.allowed_redirect_uris.length === 0 && !dirty && (
          <span className="dim">未登记：该产品暂时无法完成 SSO 登录</span>
        )}
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

function NewProjectForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: () => void;
}) {
  const [slug, setSlug] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true);
    setError(null);
    const res = await apiFetch('/api/admin/projects', {
      method: 'POST',
      body: JSON.stringify({
        slug,
        display_name: displayName || slug,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: { message?: string; code?: string };
      };
      setError(
        data.error?.message ??
          (data.error?.code === 'slug_conflict' ? 'Slug 已存在' : '保存失败'),
      );
      setSaving(false);
      return;
    }
    onCreated();
  };

  return (
    <div className="panel new-form">
      <h3>新建项目</h3>
      <label className="field">
        <span>Slug</span>
        <input
          value={slug}
          placeholder="如 zeus"
          onChange={(e) => setSlug(e.target.value)}
        />
      </label>
      <label className="field">
        <span>显示名称</span>
        <input
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
      </label>
      {error && <div className="error">{error}</div>}
      <div className="form-actions">
        <button className="btn btn--ghost" onClick={onCancel}>取消</button>
        <button className="btn btn--primary" disabled={saving} onClick={submit}>
          {saving ? <Loader2 size={14} className="spin" /> : '保存'}
        </button>
      </div>
    </div>
  );
}


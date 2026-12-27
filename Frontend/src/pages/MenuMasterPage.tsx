import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import Icon from '../components/Icon';

interface MenuNode {
  menuId: number;
  label: string;
  path: string | null;
  icon: string | null;
  isActive: boolean;
  children: MenuNode[];
}
interface Role {
  roleId: number;
  roleName: string;
}

/** Flatten the menu tree to rows in display order. */
const flatten = (nodes: MenuNode[], depth = 0): { node: MenuNode; depth: number }[] =>
  nodes.flatMap((n) => [{ node: n, depth }, ...flatten(n.children || [], depth + 1)]);

export default function MenuMasterPage() {
  const [menus, setMenus] = useState<MenuNode[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [selectedRole, setSelectedRole] = useState<number | null>(null);
  const [granted, setGranted] = useState<Set<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [layoutDirty, setLayoutDirty] = useState(false);
  const [moving, setMoving] = useState<number | null>(null);
  const [placement, setPlacement] = useState<'before' | 'inside' | 'after'>('before');
  const [layoutSaving, setLayoutSaving] = useState(false);

  const moveMenu = (sourceId: number, targetId: number | null, position = placement) => {
    if (layoutSaving || sourceId === targetId) return;
    const tree: MenuNode[] = structuredClone(menus);
    const source = flatten(tree).find(x => x.node.menuId === sourceId)?.node;
    const target = flatten(tree).find(x => x.node.menuId === targetId);
    if (!source) return;
    if (target && flatten([source]).some(x => x.node.menuId === targetId)) {
      setError('A menu cannot be moved into its own submenu.'); return;
    }
    const parent = targetId === null ? null : position === 'inside' ? target?.node
      : tree.find(n => n.children.some(c => c.menuId === targetId));
    if (parent && (parent.path || !tree.includes(parent) || source.children.length > 0)) {
      setError('Choose a top-level group for submenus. Groups with children must stay at the top level.'); return;
    }
    const remove = (nodes: MenuNode[]): MenuNode[] => nodes.filter(n => n.menuId !== sourceId)
      .map(n => ({ ...n, children: remove(n.children) }));
    const next = remove(tree);
    const destination = parent ? next.find(n => n.menuId === parent.menuId)!.children : next;
    const index = destination.findIndex(n => n.menuId === targetId);
    destination.splice(position === 'inside' || index < 0 ? destination.length : index + (position === 'after' ? 1 : 0), 0, source);
    setMenus(next); setLayoutDirty(true); setError(''); setNotice('');
  };

  const saveLayout = async () => {
    setLayoutSaving(true); setError('');
    const items = menus.flatMap((n, i) => [
      { menuId: n.menuId, parentId: null as number | null, sortOrder: i },
      ...n.children.map((c, j) => ({ menuId: c.menuId, parentId: n.menuId, sortOrder: j }))
    ]);
    try {
      await api.put('/api/menus/layout', items);
      setLayoutDirty(false); setNotice('Menu layout saved for all users. Existing role permissions are unchanged.');
      window.dispatchEvent(new CustomEvent('menus-updated'));
    } catch (e) { setError(e instanceof Error ? e.message : 'Layout save failed'); }
    finally { setLayoutSaving(false); }
  };

  useEffect(() => {
    Promise.all([api.get<MenuNode[]>('/api/menus/all'), api.get<Role[]>('/api/menus/roles')])
      .then(([m, r]) => {
        setMenus(m);
        setRoles(r);
        const firstAdmin = r.find((x) => x.roleId === 1) ?? r[0];
        if (firstAdmin) setSelectedRole(firstAdmin.roleId);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false));
  }, []);

  const loadGrants = useCallback((roleId: number) => {
    api
      .get<{ menuIds: number[] }>(`/api/menus/roles/${roleId}`)
      .then((d) => {
        setGranted(new Set(d.menuIds));
        setDirty(false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load grants'));
  }, []);

  useEffect(() => {
    if (selectedRole != null) loadGrants(selectedRole);
  }, [selectedRole, loadGrants]);

  const rows = useMemo(() => flatten(menus), [menus]);

  const toggle = (menuId: number) => {
    setGranted((prev) => {
      const next = new Set(prev);
      if (next.has(menuId)) next.delete(menuId);
      else next.add(menuId);
      return next;
    });
    setDirty(true);
  };

  const toggleGroup = (node: MenuNode) => {
    const ids = [node.menuId, ...(node.children || []).map((c) => c.menuId)];
    const allOn = ids.every((i) => granted.has(i));
    setGranted((prev) => {
      const next = new Set(prev);
      ids.forEach((i) => (allOn ? next.delete(i) : next.add(i)));
      return next;
    });
    setDirty(true);
  };

  const save = async () => {
    if (selectedRole == null) return;
    setSaving(true);
    setError('');
    try {
      await api.put(`/api/menus/roles/${selectedRole}`, { menuIds: [...granted] });
      setDirty(false);
      setNotice(`Saved — ${roles.find((r) => r.roleId === selectedRole)?.roleName ?? 'role'} updated`);
      setTimeout(() => setNotice(''), 4000);
      window.dispatchEvent(new CustomEvent('menus-updated'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="page"><p className="muted">Loading…</p></div>;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Menu Master</h1>
          <p className="page-sub">Arrange menus and submenus, and choose which menus each role can see.</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="card" style={{ padding: 16, marginBottom: 16 }}>
        <h2>Menu layout</h2>
        <p>Drag a menu handle onto another row. Choose whether to place it before, after, or inside that group. Layout changes apply to all users.</p>
        <label>Drop position <select className="filter-select" value={placement} onChange={e => setPlacement(e.target.value as typeof placement)}>
          <option value="before">Before target</option><option value="inside">Inside group</option><option value="after">After target</option>
        </select></label>{' '}
        <button className="btn primary" disabled={!layoutDirty || layoutSaving} onClick={saveLayout}>{layoutSaving ? 'Saving layout…' : 'Save layout'}</button>
        <div onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (moving !== null) moveMenu(moving, null); setMoving(null); }}
          style={{ padding: 12, marginTop: 12, border: '1px dashed #667085' }}>Drop here to move to the top level</div>
      </div>

      <div className="card menu-matrix-card">
        <div className="menu-matrix-toolbar">
          <label>
            Role
            <select
              className="filter-select"
              value={selectedRole ?? ''}
              onChange={(e) => setSelectedRole(Number(e.target.value))}
            >
              {roles.map((r) => (
                <option key={r.roleId} value={r.roleId}>
                  {r.roleId} — {r.roleName}
                </option>
              ))}
            </select>
          </label>
          <button className="btn primary" onClick={save} disabled={saving || !dirty || selectedRole == null}>
            {saving ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
          </button>
        </div>

        <table className="table menu-matrix">
          <thead>
            <tr>
              <th>Menu</th>
              <th>Move to group</th>
              <th style={{ width: 110 }}>Visible</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ node, depth }) => (
              <tr key={node.menuId} className={depth > 0 ? 'child-row' : 'group-row'}
                onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (moving !== null) moveMenu(moving, node.menuId); setMoving(null); }}>
                <td>
                  <span style={{ paddingLeft: depth * 22, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span draggable={!layoutSaving} onDragStart={e => { setMoving(node.menuId); e.dataTransfer.setData('text/plain', String(node.menuId)); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={() => setMoving(null)} title={`Drag ${node.label}`} style={{ cursor: 'grab', padding: 8 }}>⠿</span>
                    {node.icon && <Icon name={node.icon} size={15} />}
                    <span className={depth === 0 && node.children?.length ? 'menu-group-label' : ''}>{node.label}</span>
                    {node.path && <code className="menu-path">{node.path}</code>}
                  </span>
                </td>
                <td><select className="filter-select" aria-label={`Parent group for ${node.label}`} disabled={layoutSaving || node.children.length > 0}
                  value={menus.find(n => n.children.some(c => c.menuId === node.menuId))?.menuId ?? ''}
                  onChange={e => moveMenu(node.menuId, e.target.value ? Number(e.target.value) : null, 'inside')}>
                  <option value="">Top level</option>
                  {menus.filter(n => !n.path && n.menuId !== node.menuId).map(n => <option key={n.menuId} value={n.menuId}>{n.label}</option>)}
                </select></td>
                <td>
                  <input
                    type="checkbox"
                    checked={granted.has(node.menuId)}
                    onChange={() =>
                      node.children?.length && depth === 0 ? toggleGroup(node) : toggle(node.menuId)
                    }
                    disabled={!node.isActive}
                    title={!node.isActive ? 'Menu is inactive' : depth === 0 && node.children?.length ? 'Toggle whole group' : ''}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

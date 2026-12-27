import { useEffect, useState } from 'react';
import { api } from '../api';

export interface NavLeaf {
  label: string;
  to: string;
  end?: boolean;
}
export interface NavGroup {
  label: string;
  icon?: string;
  to?: string;
  end?: boolean;
  /** True when `to` is an off-site URL — rendered as a plain <a target="_blank">
   *  instead of a react-router <NavLink>, which would treat it as a route path. */
  external?: boolean;
  children?: NavGroup[];
}

/** A menu path is "external" when it's an absolute http(s) URL. */
export function isExternalUrl(path?: string | null): boolean {
  if (!path) return false;
  const p = path.trim().toLowerCase();
  return p.startsWith('http://') || p.startsWith('https://');
}

/** Fallback used when the menu API is unavailable (e.g. older backend). */
export const FALLBACK_NAV: NavGroup[] = [
  { label: 'Dashboard', icon: 'dashboard', to: '/', end: true },
  {
    label: 'CIBIL',
    icon: 'search',
    children: [
      { label: 'Checker', to: '/cibil' },
      { label: 'Analyzer', to: '/bsa-analyzer' },
    ],
  },
  {
    label: 'Masters',
    icon: 'database',
    children: [
      { label: 'Employee Master', to: '/employee-master' },
      { label: 'Employees DID', to: '/employees' },
      { label: 'Company Category', to: '/company-categories' },
      { label: 'OCR to Excel', to: '/ocr' },
      { label: 'Lead Master', to: '/lead-master' },
    ],
  },
  {
    label: 'Reports',
    icon: 'report',
    children: [
      { label: 'Dialer Live', to: '/dialer' },
      { label: 'Generic Reports', to: '/generic-reports' },
      { label: 'CIBIL Reports', to: '/reports' },
    ],
  },
  { label: 'Settings', icon: 'settings', to: '/settings' },
];

/** The PDF editor is an Admin-only screen that lives under the CIBIL section.
 *  It is injected/removed here so the sidebar rule holds no matter where the rest
 *  of the menu came from — the DB grant is what the API enforces, but this keeps
 *  the rule true even before Backend/sql/PDF-EDITOR-MENU.sql has been run (and
 *  strips the entry again if a grant was ever added for a non-admin role). */
const PDF_EDITOR_LEAF: NavGroup = { label: 'PDF Editor', to: '/pdf-editor' };
const CALL_RECORDINGS_LEAF: NavGroup = { label: 'Call Recordings', to: '/call-recordings' };
const OFFERS_LEAF: NavGroup = { label: 'Offers', to: '/offers' };

function applyPdfEditorRule(nav: NavGroup[], isAdmin: boolean): NavGroup[] {
  const hasLeaf = (g: NavGroup) => g.children?.some((c) => c.to === '/pdf-editor') || g.to === '/pdf-editor';
  if (!isAdmin) {
    return nav
      .filter((g) => g.to !== '/pdf-editor')
      .map((g) => (g.children ? { ...g, children: g.children.filter((c) => c.to !== '/pdf-editor') } : g));
  }
  if (nav.some(hasLeaf)) return nav;
  const cibil = nav.find((g) => !g.to && g.label.toUpperCase() === 'CIBIL');
  if (!cibil?.children) return nav;
  return nav.map((g) =>
    g === cibil ? { ...g, children: [...g.children!, PDF_EDITOR_LEAF] } : g
  );
}

function applyRecordingRule(nav: NavGroup[], isAdmin: boolean): NavGroup[] {
  if (!isAdmin) {
    return nav
      .filter(g => g.to !== CALL_RECORDINGS_LEAF.to)
      .map(g => g.children ? { ...g, children: g.children.filter(c => c.to !== CALL_RECORDINGS_LEAF.to) } : g);
  }
  if (nav.some(g => g.to === CALL_RECORDINGS_LEAF.to || g.children?.some(c => c.to === CALL_RECORDINGS_LEAF.to))) return nav;
  const reports = nav.find(g => !g.to && g.label.toLowerCase() === 'reports');
  if (!reports) return [...nav, CALL_RECORDINGS_LEAF];
  return nav.map(g => g === reports ? { ...g, children: [...(g.children ?? []), CALL_RECORDINGS_LEAF] } : g);
}

function applyOffersRule(nav: NavGroup[], isAdmin: boolean): NavGroup[] {
  if (!isAdmin) return nav.filter(g => g.to !== OFFERS_LEAF.to)
    .map(g => g.children ? { ...g, children: g.children.filter(c => c.to !== OFFERS_LEAF.to) } : g);
  if (nav.some(g => g.to === OFFERS_LEAF.to || g.children?.some(c => c.to === OFFERS_LEAF.to))) return nav;
  const admin = nav.find(g => !g.to && g.label.toLowerCase() === 'administration');
  if (!admin) return [...nav, { label: 'Administration', icon: 'shield', children: [OFFERS_LEAF] }];
  return nav.map(g => g === admin ? { ...g, children: [...(g.children ?? []), OFFERS_LEAF] } : g);
}

interface ApiMenuNode {
  menuId: number;
  label: string;
  path: string | null;
  icon: string | null;
  children: ApiMenuNode[];
}

/** Sidebar menus for the signed-in role. Falls back to the static NAV on error.
 *  Bump `reloadKey` to re-fetch (e.g. after saving the Menu Master). */
export function useMenus(isAdmin: boolean, reloadKey = 0): NavGroup[] {
  const [nav, setNav] = useState<NavGroup[]>(() => {
    if (isAdmin) {
      return applyOffersRule(applyRecordingRule(applyPdfEditorRule([
        ...FALLBACK_NAV.slice(0, 4),
        {
          label: 'Administration',
          icon: 'shield',
          children: [
            { label: 'CIBIL Limit Requests', to: '/limit-requests' },
            { label: 'Access Control', to: '/access-control' },
            { label: 'Menu Master', to: '/menu-master' },
            { label: 'Role & Privilege Master', to: '/role-master' },
            { label: 'Error Log', to: '/error-logs' },
          ],
        },
        FALLBACK_NAV[4],
      ], isAdmin), isAdmin), isAdmin);
    }
    return applyOffersRule(applyRecordingRule(applyPdfEditorRule(FALLBACK_NAV, isAdmin), isAdmin), isAdmin);
  });

  useEffect(() => {
    let alive = true;
    api
      .get<ApiMenuNode[]>('/api/menus')
      .then((nodes) => {
        if (!alive || !Array.isArray(nodes) || nodes.length === 0) return;
        const map = (list: ApiMenuNode[]): NavGroup[] =>
          list.map((n) => ({
            label: n.label,
            icon: n.icon ?? undefined,
            to: n.path ?? undefined,
            external: isExternalUrl(n.path),
            children: n.children?.length ? map(n.children) : undefined,
          }));
        const translated = applyRecordingRule(applyPdfEditorRule(map(nodes), isAdmin), isAdmin);
        // Administration group is authoritative from the DB when present;
        // otherwise admins still get it so they can reach Menu Master.
        const hasAdmin = translated.some((g) => g.label === 'Administration');
        const finalNav = isAdmin && !hasAdmin
          ? [
              ...translated,
              {
                label: 'Administration',
                icon: 'shield',
                children: [
                  { label: 'CIBIL Limit Requests', to: '/limit-requests' },
                  { label: 'Access Control', to: '/access-control' },
                  { label: 'Menu Master', to: '/menu-master' },
                  { label: 'Role & Privilege Master', to: '/role-master' },
                  { label: 'Error Log', to: '/error-logs' },
                ],
              },
            ]
          : translated;
        setNav(applyOffersRule(finalNav, isAdmin));
      })
      .catch(() => {
        /* keep fallback */
      });
    return () => {
      alive = false;
    };
  }, [isAdmin, reloadKey]);

  return nav;
}

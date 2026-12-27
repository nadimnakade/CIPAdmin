import { FormEvent, useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { confirmAction } from '../lib/confirm';
import { toast } from '../lib/toast';
import Icon from '../components/Icon';
import { Pager, SortArrow } from '../components/tableView';
import OfferRichEditor, { OfferBlock, OfferDocument, offerDocumentText, parseOfferDocument } from '../components/OfferRichEditor';

type OfferType = 'BANK' | 'CONTEST';
type ContentMode = 'FILE' | 'EDITOR';
type SortKey = 'title' | 'offerType' | 'contentMode' | 'fromDate' | 'toDate' | 'updatedAt';
interface OfferRow {
  id: number; offerType: OfferType; title: string; contentMode: ContentMode;
  fileName: string | null; fileCount: number; fromDate: string; toDate: string; createdAt: string; updatedAt: string;
}
interface OfferFile { id: string; name: string; size: number; contentType: string }
interface OfferDetail extends OfferRow { contentJson: string | null; files: OfferFile[] }
interface OfferList { total: number; page: number; pageSize: number; rows: OfferRow[] }
interface FormState {
  offerType: OfferType; title: string; contentMode: ContentMode; fromDate: string; toDate: string;
  files: File[]; existingFiles: OfferFile[]; removeFileIds: string[]; blocks: OfferBlock[];
}

const emptyForm = (): FormState => ({
  offerType: 'BANK', title: '', contentMode: 'FILE', fromDate: '', toDate: '',
  files: [], existingFiles: [], removeFileIds: [], blocks: [{ type: 'p', align: 'left', runs: [] }],
});
const errorText = (error: unknown, fallback: string) => error instanceof ApiError || error instanceof Error ? error.message : fallback;
const offerLabel = (type: OfferType) => type === 'BANK' ? 'Bank Offer' : 'Contest Offer';

export default function OffersPage() {
  const [rows, setRows] = useState<OfferRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [filterType, setFilterType] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'fromDate', dir: 'desc' });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [editorKey, setEditorKey] = useState(0);
  const [preview, setPreview] = useState<OfferDetail | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page + 1), pageSize: String(pageSize), sortBy: sort.key, sortDir: sort.dir });
      if (filterType) params.set('offerType', filterType);
      if (search.trim()) params.set('search', search.trim());
      const result = await api.get<OfferList>(`/api/offers?${params}`);
      setRows(result.rows);
      setTotal(result.total);
    } catch (e) { setRows([]); setTotal(0); setError(errorText(e, 'Could not load offers.')); }
    finally { setLoading(false); }
  }, [page, pageSize, filterType, search, sort]);

  useEffect(() => { void load(); }, [load]);
  const toggleSort = (key: SortKey) => {
    setPage(0);
    setSort((previous) => previous.key === key
      ? { key, dir: previous.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: 'asc' });
  };

  const openCreate = () => {
    setEditId(null); setForm(emptyForm()); setEditorKey((key) => key + 1); setError(''); setFormOpen(true); setPreview(null);
  };
  const openEdit = async (id: number) => {
    setBusy(true); setError('');
    try {
      const detail = await api.get<OfferDetail>(`/api/offers/${id}`);
      setEditId(id);
      setForm({ offerType: detail.offerType, title: detail.title, contentMode: detail.contentMode,
        fromDate: detail.fromDate, toDate: detail.toDate, files: [], existingFiles: detail.files || [], removeFileIds: [],
        blocks: parseOfferDocument(detail.contentJson) });
      setEditorKey((key) => key + 1); setFormOpen(true); setPreview(null);
    } catch (e) { setError(errorText(e, 'Could not open the offer.')); }
    finally { setBusy(false); }
  };
  const openPreview = async (id: number) => {
    setBusy(true); setError('');
    try { setPreview(await api.get<OfferDetail>(`/api/offers/${id}`)); setFormOpen(false); }
    catch (e) { setError(errorText(e, 'Could not preview the offer.')); }
    finally { setBusy(false); }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (form.fromDate > form.toDate) { setError('To date must be on or after from date.'); return; }
    const keptFiles = form.existingFiles.filter((file) => !form.removeFileIds.includes(file.id));
    if (form.contentMode === 'FILE' && keptFiles.length + form.files.length === 0) { setError('Choose at least one attachment.'); return; }
    if (form.contentMode === 'FILE' && (keptFiles.length + form.files.length > 10 ||
      keptFiles.reduce((size, file) => size + file.size, 0) + form.files.reduce((size, file) => size + file.size, 0) > 25 * 1024 * 1024)) {
      setError('An offer may have up to 10 files totaling 25 MB.'); return;
    }
    if (form.contentMode === 'EDITOR' && !offerDocumentText(form.blocks)) { setError('Write the offer content.'); return; }
    const data = new FormData();
    data.append('offerType', form.offerType);
    data.append('title', form.title.trim());
    data.append('contentMode', form.contentMode);
    data.append('fromDate', form.fromDate);
    data.append('toDate', form.toDate);
    if (form.contentMode === 'EDITOR') data.append('contentJson', JSON.stringify(form.blocks));
    if (form.contentMode === 'FILE') {
      form.files.forEach((file) => data.append('files', file));
      form.removeFileIds.forEach((id) => data.append('removeFileIds', id));
    }
    setBusy(true); setError('');
    try {
      await api.upload(`/api/offers${editId ? `/${editId}` : ''}`, data, editId ? 'PUT' : 'POST');
      toast.success(editId ? 'Offer updated.' : 'Offer created.');
      setFormOpen(false); setEditId(null); await load();
    } catch (e) { setError(errorText(e, 'Could not save the offer.')); }
    finally { setBusy(false); }
  };
  const remove = async (row: OfferRow) => {
    const confirmed = await confirmAction({ title: `Delete “${row.title}”?`,
      text: 'The offer and all its uploaded files will be removed permanently.', confirmText: 'Delete', tone: 'danger' });
    if (!confirmed) return;
    setBusy(true); setError('');
    try {
      await api.delete(`/api/offers/${row.id}`);
      if (preview?.id === row.id) setPreview(null);
      toast.success('Offer deleted.');
      if (rows.length === 1 && page > 0) setPage(page - 1); else await load();
    } catch (e) { setError(errorText(e, 'Could not delete the offer.')); }
    finally { setBusy(false); }
  };
  const download = async (offerId: number, fileName: string, fileId?: string) => {
    setBusy(true); setError('');
    try {
      const blob = await api.download(fileId
        ? `/api/offers/${offerId}/files/${encodeURIComponent(fileId)}`
        : `/api/offers/${offerId}/file`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = fileName || 'offer';
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { setError(errorText(e, 'Could not download the file.')); }
    finally { setBusy(false); }
  };

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return <div className="page">
    <div className="page-head">
      <div><h1>Offers</h1><p className="page-sub">Manage bank and contest offers, documents, and date ranges.</p></div>
      <button className="btn primary" type="button" onClick={openCreate}><Icon name="plus" /> New offer</button>
    </div>
    {error && <div className="alert error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}

    {formOpen ? <form className="card offer-form" onSubmit={save}>
      <div className="offer-form-heading"><h2>{editId ? 'Edit offer' : 'New offer'}</h2>
        <button className="btn" type="button" onClick={() => setFormOpen(false)}>Cancel</button></div>
      <div className="offer-form-grid">
        <label>Offer type
          <select className="inp" value={form.offerType} onChange={(e) => setForm({ ...form, offerType: e.target.value as OfferType })}>
            <option value="BANK">Bank Offer</option><option value="CONTEST">Contest Offer</option>
          </select>
        </label>
        <label>Title
          <input className="inp" required maxLength={200} value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. December cashback offer" />
        </label>
        <label>From date
          <input className="inp" required type="date" value={form.fromDate}
            onChange={(e) => setForm({ ...form, fromDate: e.target.value })} />
        </label>
        <label>To date
          <input className="inp" required type="date" min={form.fromDate} value={form.toDate}
            onChange={(e) => setForm({ ...form, toDate: e.target.value })} />
        </label>
      </div>
      <fieldset className="offer-mode">
        <legend>Offer content — choose one</legend>
        <label><input type="radio" checked={form.contentMode === 'FILE'} onChange={() => setForm({ ...form, contentMode: 'FILE' })} /> Upload document</label>
        <label><input type="radio" checked={form.contentMode === 'EDITOR'} onChange={() => setForm({ ...form, contentMode: 'EDITOR', files: [] })} /> Write in editor</label>
      </fieldset>
      {form.contentMode === 'FILE' ? <div className="offer-upload">
        <label htmlFor="offer-file">Attachments (up to 10 files, 20 MB each, 25 MB total)</label>
        <input key={editorKey} id="offer-file" type="file" multiple
          accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.jpg,.jpeg,.png,.gif,.webp,.bmp,.tif,.tiff,.avif,.heic,.heif,.ico"
          onChange={(e) => setForm({ ...form, files: Array.from(e.target.files || []) })} />
        <p className="muted">PDF, common images, Excel, Word, CSV and UTF-8 TXT. SVG is not accepted.</p>
        {form.existingFiles.length > 0 && <div className="offer-file-list"><strong>Current files</strong>
          {form.existingFiles.map((file) => <label key={file.id} className="offer-file-item">
            <input type="checkbox" checked={form.removeFileIds.includes(file.id)} onChange={(event) => setForm((current) => ({
              ...current, removeFileIds: event.target.checked
                ? [...current.removeFileIds, file.id]
                : current.removeFileIds.filter((id) => id !== file.id),
            }))} /> Remove {file.name} <span className="muted">({(file.size / 1024).toFixed(0)} KB)</span>
          </label>)}
        </div>}
        {form.files.length > 0 && <div className="offer-file-list"><strong>New files</strong>
          {form.files.map((file, index) => <div key={`${file.name}-${index}`} className="offer-file-item">
            {file.name} <span className="muted">({(file.size / 1024).toFixed(0)} KB)</span>
            <button type="button" className="btn small" onClick={() => setForm((current) => ({ ...current, files: current.files.filter((_, i) => i !== index) }))}>Remove</button>
          </div>)}
        </div>}
      </div> : <OfferRichEditor value={form.blocks} onChange={(blocks) => setForm((state) => ({ ...state, blocks }))} resetKey={editorKey} />}
      <div className="offer-actions"><button className="btn primary" disabled={busy} type="submit">{busy ? 'Saving…' : editId ? 'Save changes' : 'Create offer'}</button></div>
    </form> : null}

    {preview && <section className="card offer-preview" aria-label="Offer preview">
      <div className="offer-form-heading"><div><h2>{preview.title}</h2><p className="muted">{offerLabel(preview.offerType)} · {preview.fromDate} to {preview.toDate}</p></div>
        <button className="btn" type="button" onClick={() => setPreview(null)}>Close</button></div>
      {preview.contentMode === 'EDITOR' ? <OfferDocument blocks={parseOfferDocument(preview.contentJson)} /> :
        <div className="offer-file-list">{preview.files.map((file) => <div key={file.id} className="offer-file-item">
          <span>{file.name} <span className="muted">({(file.size / 1024).toFixed(0)} KB)</span></span>
          <button className="btn secondary small" type="button" disabled={busy} onClick={() => void download(preview.id, file.name, file.id)}>Download</button>
        </div>)}</div>}
    </section>}

    <div className="card">
      <div className="card-head"><h3>Filters</h3></div>
      <div className="card-body">
        <form className="filter-grid offer-filter-grid" onSubmit={(event) => { event.preventDefault(); setPage(0); setSearch(searchInput.trim()); if (page === 0 && search === searchInput.trim()) void load(); }}>
          <div className="field">
            <label className="field-label" htmlFor="offer-search">Search</label>
            <input id="offer-search" className="inp" placeholder="Title or document name…" maxLength={100}
              value={searchInput} onChange={(event) => setSearchInput(event.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="offer-type">Offer type</label>
            <select id="offer-type" className="inp" value={filterType} onChange={(event) => { setFilterType(event.target.value); setPage(0); }}>
              <option value="">All offers</option><option value="BANK">Bank offers</option><option value="CONTEST">Contest offers</option>
            </select>
          </div>
          <div className="filter-actions">
            <button className="btn primary" type="submit" disabled={loading}><Icon name="search" /> Search</button>
            <button className="btn secondary" type="button" onClick={() => { setSearchInput(''); setSearch(''); setFilterType(''); setPage(0); }}><Icon name="refresh" /> Reset</button>
          </div>
        </form>
      </div>
    </div>

    <div className="card">
      <div className="card-head"><h3>Offers</h3><span className="card-head-note">{loading ? 'Loading…' : `${total.toLocaleString('en-IN')} found`}</span></div>
      <div className="table-wrap"><table className="data-table offer-grid">
        <thead><tr>
          {([['title', 'Offer'], ['offerType', 'Type'], ['contentMode', 'Content'], ['fromDate', 'From'], ['toDate', 'To']] as const).map(([key, label]) =>
            <th key={key} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
              <button className="offer-sort-btn" type="button" onClick={() => toggleSort(key)}>{label}<SortArrow active={sort.key === key} dir={sort.dir} /></button>
            </th>)}
          <th>Status</th>
          <th aria-sort={sort.key === 'updatedAt' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <button className="offer-sort-btn" type="button" onClick={() => toggleSort('updatedAt')}>Updated<SortArrow active={sort.key === 'updatedAt'} dir={sort.dir} /></button>
          </th>
          <th className="num">Actions</th>
        </tr></thead>
        <tbody>
          {rows.map((row) => <tr key={row.id}>
            <td><span className="cell-strong">{row.title}</span></td><td>{offerLabel(row.offerType)}</td>
            <td>{row.contentMode === 'FILE' ? `${row.fileCount} file${row.fileCount === 1 ? '' : 's'}${row.fileName ? ` · ${row.fileName}` : ''}` : 'Rich text'}</td>
            <td className="nowrap">{row.fromDate}</td><td className="nowrap">{row.toDate}</td>
            <td><span className={`badge ${row.toDate < today ? 'gray' : row.fromDate > today ? 'blue' : 'green'}`}>
              {row.toDate < today ? 'Expired' : row.fromDate > today ? 'Upcoming' : 'Active'}</span></td>
            <td className="nowrap">{row.updatedAt?.slice(0, 10) || '—'}</td>
            <td className="offer-row-actions num">
              <button className="btn small" disabled={busy} type="button" onClick={() => void openPreview(row.id)}>View</button>
              {row.contentMode === 'FILE' && <button className="btn small" disabled={busy} type="button" onClick={() => void download(row.id, row.fileName || 'offer')}>Download first</button>}
              <button className="btn small" disabled={busy} type="button" onClick={() => void openEdit(row.id)}>Edit</button>
              <button className="btn small danger" disabled={busy} type="button" onClick={() => void remove(row)}>Delete</button>
            </td>
          </tr>)}
          {!loading && rows.length === 0 && <tr><td colSpan={8} className="empty-cell">No offers match these filters.</td></tr>}
          {loading && <tr><td colSpan={8} className="empty-cell">Loading offers…</td></tr>}
        </tbody>
      </table></div>
      <div className="card-foot">
        <Pager page={page} pageSize={pageSize} totalRows={total} totalPages={Math.max(1, Math.ceil(total / pageSize))}
          onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(0); }} />
      </div>
    </div>
  </div>;
}

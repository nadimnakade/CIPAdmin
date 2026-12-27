import { FormEvent, useState } from 'react';
import { api, ApiError } from '../api';

interface RecordingRow {
  id: number;
  fileName: string;
  caller: string;
  contact: string;
  leadKey: number | null;
  calledAt: string;
}

interface RecordingPage {
  total: number;
  page: number;
  pageSize: number;
  rows: RecordingRow[];
  windowHours: number;
}

export default function CallRecordingsPage() {
  const [code, setCode] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [data, setData] = useState<RecordingPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async (page = 1) => {
    if (busy || !code) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.post<RecordingPage>('/api/call-recordings/search', {
        accessCode: code, page, pageSize: 25,
      });
      setData(result);
      setUnlocked(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        setUnlocked(false);
        setData(null);
      }
      setError(e instanceof Error ? e.message : 'Could not load recordings.');
    } finally {
      setBusy(false);
    }
  };

  const unlock = (e: FormEvent) => { e.preventDefault(); void load(1); };
  const from = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.page * data.pageSize, data.total) : 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Call Recordings</h1>
          <p className="page-sub">Recordings from the rolling last 24 hours, up to the current server time.</p>
        </div>
      </div>

      {!unlocked ? (
        <form className="card" onSubmit={unlock} style={{ maxWidth: 460, padding: 24 }}>
          <h2>Enter access code</h2>
          <p className="muted">Admin access is required. The code is checked by the server and is not saved in your browser.</p>
          <label htmlFor="recordings-code">Access code</label>
          <input id="recordings-code" className="filter-select" type="password" autoComplete="off"
            value={code} onChange={e => setCode(e.target.value)} required style={{ display: 'block', width: '100%', margin: '8px 0 16px' }} />
          <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Show recordings'}</button>
        </form>
      ) : (
        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div>
              <h2>Last 24 hours</h2>
              <p className="muted">{data?.total.toLocaleString('en-IN') ?? 0} recordings · showing {from}–{to}</p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" type="button" onClick={() => void load(data?.page ?? 1)} disabled={busy}>{busy ? 'Refreshing…' : 'Refresh'}</button>
              <button className="btn" type="button" onClick={() => { setUnlocked(false); setData(null); setCode(''); setError(''); }}>Lock</button>
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead><tr><th>Call time</th><th>Caller</th><th>Contact</th><th>Lead key</th><th>Recording file</th></tr></thead>
              <tbody>
                {data?.rows.map(row => <tr key={row.id}>
                  <td>{row.calledAt}</td><td>{row.caller}</td><td>{row.contact}</td>
                  <td>{row.leadKey ?? '—'}</td><td>{row.fileName}</td>
                </tr>)}
                {data?.rows.length === 0 && <tr><td colSpan={5}>No recordings in the last 24 hours.</td></tr>}
              </tbody>
            </table>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12, marginTop: 16 }}>
            <button className="btn" type="button" disabled={busy || !data || data.page <= 1} onClick={() => void load((data?.page ?? 1) - 1)}>Previous</button>
            <span>Page {data?.page ?? 1}</span>
            <button className="btn" type="button" disabled={busy || !data || to >= data.total} onClick={() => void load((data?.page ?? 1) + 1)}>Next</button>
          </div>
        </div>
      )}
      {error && <div className="alert error" role="alert" style={{ marginTop: 16 }}>{error}</div>}
    </div>
  );
}

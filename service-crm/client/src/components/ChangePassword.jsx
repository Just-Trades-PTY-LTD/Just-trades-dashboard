import { useState } from 'react';
import { api } from '../lib/api.js';

// My account: the signed-in person's own name/email and a Change password
// form. Used by every account type (Staff and Admin via the "Your name ▾"
// menu, Technicians via their My Account tab). It only ever changes the
// signed-in account's own password (POST /api/auth/change-password, which
// checks the current password first).
export default function MyAccount({ user }) {
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    if (form.newPassword !== form.confirm) return setMessage({ error: true, text: 'The new passwords don’t match.' });
    setBusy(true);
    try {
      await api.auth.changePassword(form.currentPassword, form.newPassword);
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      setMessage({ text: 'Password changed.' });
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="panel" style={{ padding: 18, maxWidth: 520 }} onSubmit={submit} data-testid="my-account">
      <div style={{ fontSize: 14, fontWeight: 600 }}>{user.name}</div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginBottom: 14 }}>{user.email}</div>
      <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 8 }}>Change password</div>
      {message && (
        <div className={`notice ${message.error ? 'error' : ''}`} style={{ marginBottom: 10 }}>
          {message.text}
        </div>
      )}
      {[
        ['currentPassword', 'Current password', 'current-password'],
        ['newPassword', 'New password (min 8 characters)', 'new-password'],
        ['confirm', 'Confirm new password', 'new-password'],
      ].map(([key, label, autoComplete]) => (
        <div className="field" key={key} style={{ marginBottom: 10 }}>
          <label>{label}</label>
          <input
            type="password"
            autoComplete={autoComplete}
            value={form[key]}
            onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
            required
            minLength={key === 'currentPassword' ? 1 : 8}
          />
        </div>
      ))}
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}

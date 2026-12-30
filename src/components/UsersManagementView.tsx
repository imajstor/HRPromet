import { Trash2, UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, createUser, deleteUser, fetchUsers, updateUser } from '../api';
import type { AuthUser, UserRole } from '../types';

interface UsersManagementViewProps {
  token: string;
  currentUser: AuthUser;
}

export function UsersManagementView({ token, currentUser }: UsersManagementViewProps) {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Create user form
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('viewer');
  const [creatingUser, setCreatingUser] = useState(false);

  // Inline password reset
  const [resetUserId, setResetUserId] = useState<number | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');

  async function loadUsers() {
    setLoading(true);
    try {
      const u = await fetchUsers(token);
      setUsers(u.users);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Greška pri učitavanju korisnika.',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadUsers();
  }, [token]);

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setCreatingUser(true);
    setFeedback(null);
    try {
      await createUser(token, {
        username: newUsername,
        displayName: newDisplayName,
        password: newPassword,
        role: newRole,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('viewer');
      setFeedback({ type: 'ok', text: 'Novi korisnički račun uspješno je kreiran.' });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Kreiranje korisnika nije uspjelo.',
      });
    } finally {
      setCreatingUser(false);
    }
  }

  async function handleToggleActive(user: AuthUser) {
    setFeedback(null);
    try {
      await updateUser(token, user.id, { isActive: !user.isActive });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Ažuriranje korisnika nije uspjelo.',
      });
    }
  }

  async function handleRoleChange(user: AuthUser, role: UserRole) {
    setFeedback(null);
    try {
      await updateUser(token, user.id, { role });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Promjena uloge nije uspjela.',
      });
    }
  }

  async function handlePasswordReset(e: FormEvent) {
    e.preventDefault();
    if (resetUserId === null) return;
    setFeedback(null);
    try {
      await updateUser(token, resetUserId, { password: resetPasswordVal });
      setResetUserId(null);
      setResetPasswordVal('');
      setFeedback({ type: 'ok', text: 'Lozinka korisnika uspješno je promijenjena.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Promjena lozinke nije uspjela.',
      });
    }
  }

  async function handleDeleteUser(user: AuthUser) {
    setFeedback(null);
    try {
      await deleteUser(token, user.id);
      setFeedback({ type: 'ok', text: `Korisnik ${user.username} je uklonjen.` });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Brisanje korisnika nije uspjelo.',
      });
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-[1200px] mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-100">Korisnici</h1>
          <p className="mt-1 text-sm text-slate-400">
            Dodajte ovlaštene korisnike za pregled karte i podataka ili dodijelite administratorska prava.
          </p>
        </div>

        {feedback && (
          <div
            role="status"
            className={`p-3.5 text-xs rounded-lg border ${
              feedback.type === 'ok'
                ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-200'
                : 'bg-red-950/50 border-red-500/30 text-red-200'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <section className="bg-[#131C2B] border border-slate-400/15 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Upravljanje korisničkim računima
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Pregled postojećih korisnika, uređivanje uloga, statusa aktivnosti i lozinki.
            </p>
          </div>

          <form
            onSubmit={handleCreateUser}
            className="p-4 bg-[#0B111B] border border-slate-400/15 rounded-lg grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Korisničko ime</label>
              <input
                type="text"
                required
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="ivan.horvat"
                className="w-full px-3 py-2 text-xs bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Ime i prezime</label>
              <input
                type="text"
                required
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Ivan Horvat"
                className="w-full px-3 py-2 text-xs bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Lozinka (min. 8)</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 text-xs bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Uloga</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 text-xs bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
              >
                <option value="viewer">Preglednik</option>
                <option value="admin">Administrator</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={creatingUser}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 rounded transition-colors cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Dodaj korisnika</span>
            </button>
          </form>

          {resetUserId !== null && (
            <form
              onSubmit={handlePasswordReset}
              className="p-4 bg-[#0B111B] border border-amber-500/30 rounded-lg flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs text-amber-300 mb-1">
                  Nova lozinka za odabranog korisnika (min. 8 znakova)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={resetPasswordVal}
                  onChange={(e) => setResetPasswordVal(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-[#131C2B] border border-slate-400/20 rounded text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded cursor-pointer"
              >
                Spremi lozinku
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetUserId(null);
                  setResetPasswordVal('');
                }}
                className="px-4 py-2 text-xs text-slate-300 hover:text-white bg-[#131C2B] border border-slate-400/20 rounded cursor-pointer"
              >
                Odustani
              </button>
            </form>
          )}

          <div className="overflow-x-auto border border-slate-400/15 rounded-lg">
            <table className="w-full text-xs">
              <thead className="bg-[#0B111B] text-slate-400 border-b border-slate-400/15">
                <tr>
                  <th className="py-2.5 px-3 text-left font-medium">Korisničko ime</th>
                  <th className="py-2.5 px-3 text-left font-medium">Ime i prezime</th>
                  <th className="py-2.5 px-3 text-left font-medium">Uloga</th>
                  <th className="py-2.5 px-3 text-left font-medium">Status</th>
                  <th className="py-2.5 px-3 text-right font-medium">Radnje</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-400/10">
                {users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  return (
                    <tr key={u.id} className="hover:bg-slate-800/40">
                      <td className="py-2.5 px-3 font-mono-tabular font-medium text-slate-100">
                        {u.username}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300">{u.displayName}</td>
                      <td className="py-2.5 px-3">
                        <select
                          value={u.role}
                          disabled={isSelf}
                          onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                          className="px-2 py-1 text-xs bg-[#0B111B] border border-slate-400/20 rounded text-slate-200 disabled:opacity-60"
                        >
                          <option value="viewer">Preglednik</option>
                          <option value="admin">Administrator</option>
                        </select>
                      </td>
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => handleToggleActive(u)}
                          className={`text-xs font-medium disabled:opacity-60 cursor-pointer ${
                            u.isActive ? 'text-emerald-400' : 'text-slate-500'
                          }`}
                        >
                          {u.isActive ? 'Aktivan' : 'Onemogućen'}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setResetUserId(u.id);
                            setResetPasswordVal('');
                          }}
                          className="px-2.5 py-1 text-xs text-slate-300 hover:text-amber-300 bg-[#0B111B] border border-slate-400/20 rounded cursor-pointer"
                        >
                          Promijeni lozinku
                        </button>
                        {!isSelf && (
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u)}
                            title="Obriši korisnika"
                            className="inline-flex items-center p-1.5 text-slate-400 hover:text-red-400 bg-[#0B111B] border border-slate-400/20 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!loading && users.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      Nema korisničkih računa za prikaz.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

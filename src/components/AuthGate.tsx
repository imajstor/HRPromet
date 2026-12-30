import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, UserCheck } from 'lucide-react';
import { ApiError, loginUser, setupInitialAdmin } from '../api';
import type { AuthUser } from '../types';

interface AuthGateProps {
  needsInitialSetup: boolean;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

export function AuthGate({ needsInitialSetup, onAuthenticated }: AuthGateProps) {
  const [username, setUsername] = useState(needsInitialSetup ? 'admin' : '');
  const [displayName, setDisplayName] = useState('Glavni administrator');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (needsInitialSetup) {
      if (password.length < 8) {
        setError('Lozinka mora sadržavati najmanje 8 znakova.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Lozinke se ne podudaraju.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const result = needsInitialSetup
        ? await setupInitialAdmin({ username, displayName, password })
        : await loginUser({ username, password });
      onAuthenticated(result.token, result.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Povezivanje s poslužiteljem nije uspjelo.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0B111B] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#131C2B] border border-slate-400/15 rounded-xl p-8">
        <div className="mb-6">
          <p className="text-xs font-medium text-amber-400 mb-2">
            Hrvatske ceste · Prometna telemetrija
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-100">
            {needsInitialSetup
              ? 'Postavljanje administratorskog računa'
              : 'Privatni pristup sustavu HC Promet'}
          </h1>
          <p className="mt-2 text-sm text-slate-400 leading-relaxed">
            {needsInitialSetup
              ? 'Prvo pokretanje sustava zahtijeva definiranje inicijalne administratorske lozinke za pristup karti i bazi brojača.'
              : 'Prijavite se korisničkim imenom i lozinkom za pregled brojača prometa i vremenskih trendova.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="auth-username"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Korisničko ime
            </label>
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="npr. admin"
              className="w-full px-3.5 py-2.5 text-sm bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
            />
          </div>

          {needsInitialSetup && (
            <div>
              <label
                htmlFor="auth-display"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Ime i prezime
              </label>
              <input
                id="auth-display"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-password"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Lozinka
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={needsInitialSetup ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={needsInitialSetup ? 'Najmanje 8 znakova' : 'Unesite lozinku'}
              className="w-full px-3.5 py-2.5 text-sm bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
            />
          </div>

          {needsInitialSetup && (
            <div>
              <label
                htmlFor="auth-confirm"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Potvrda lozinke
              </label>
              <input
                id="auth-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Ponovite lozinku"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B111B] border border-slate-400/20 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3 text-xs text-red-200 bg-red-950/60 border border-red-500/30 rounded-lg"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
          >
            {needsInitialSetup ? (
              <ShieldCheck className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
            <span>
              {submitting
                ? 'Obrada u tijeku...'
                : needsInitialSetup
                  ? 'Spremi i otvori sustav'
                  : 'Prijavi se'}
            </span>
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-400/10 flex items-center gap-2 text-xs text-slate-400">
          <UserCheck className="w-4 h-4 text-slate-500 shrink-0" />
          <span>
            Pristup je zaštićen sesijom na poslužitelju. Podaci se prikupljaju sustavno u SQLite bazu.
          </span>
        </div>
      </div>
    </div>
  );
}

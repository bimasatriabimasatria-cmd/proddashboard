import { useEffect, useState } from 'react';
import { supabase } from './lib/supabaseClient';
import CompositeCoreDashboard from './components/CompositeCoreDashboard';

export default function App() {
  const [session, setSession] = useState(null);
  const [role, setRole] = useState('viewer');
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');

  async function loadRole(userId) {
    const { data, error } = await supabase
      .from('profiles')
      .select('role')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      console.error('Gagal membaca role profiles:', error);
      setRole('viewer');
      return;
    }

    setRole(data?.role === 'operator' ? 'operator' : 'viewer');
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
      if (data.session?.user?.id) loadRole(data.session.user.id);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession ?? null);
      if (nextSession?.user?.id) loadRole(nextSession.user.id);
      else setRole('viewer');
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setAuthError(error.message);
  }

  if (loading) {
    return <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center">Memuat sesi...</div>;
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <form onSubmit={handleLogin} className="w-full max-w-sm rounded-xl border border-slate-800 bg-slate-900 p-6 space-y-4">
          <h1 className="text-lg font-semibold">Login Dashboard Produksi</h1>
          <p className="text-xs text-slate-400">Gunakan akun Supabase Auth (Bos = viewer, Operator = operator).</p>
          <input
            type="email"
            required
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm"
          />
          <input
            type="password"
            required
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm"
          />
          {authError && <p className="text-xs text-rose-400">{authError}</p>}
          <button type="submit" className="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2 text-sm font-medium">
            Masuk
          </button>
        </form>
      </div>
    );
  }

  return (
    <CompositeCoreDashboard
      userRole={role}
      userEmail={session.user.email}
      onLogout={() => supabase.auth.signOut()}
    />
  );
}
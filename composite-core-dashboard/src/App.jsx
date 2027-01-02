import { useEffect, useState } from 'react';
import { Factory, Lock, Mail, LogIn, Loader2 } from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import CompositeCoreDashboard from './components/CompositeCoreDashboard';

const ACCENT_HEX = '#E87A3E';

export default function App() {
  const [session, setSession] = useState(null);
  const [role, setRole] = useState('viewer');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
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
    let active = true;

    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session ?? null);
      if (data.session?.user?.id) loadRole(data.session.user.id);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession ?? null);
      if (nextSession?.user?.id) loadRole(nextSession.user.id);
      else setRole('viewer');
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError('');
    setSubmitting(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setAuthError(error.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF6F3] text-[#241C18] flex items-center justify-center p-4">
        <div className="inline-flex items-center gap-2.5 px-5 py-3 rounded-2xl bg-white border border-[#E8DDD5] shadow-xs text-sm font-mono">
          <Loader2 className="w-4 h-4 animate-spin text-[#E87A3E]" />
          <span>Memuat sesi...</span>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-[#FAF6F3] text-[#241C18] flex items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm rounded-2xl border border-[#E8DDD5] bg-white p-6 space-y-4 shadow-xs"
        >
          <div className="flex items-center gap-3 pb-2 border-b border-[#EFE6DF]">
            <div
              className="p-2.5 rounded-xl text-white shadow-xs shrink-0"
              style={{ backgroundColor: ACCENT_HEX }}
            >
              <Factory className="w-5 h-5" />
            </div>
            <div>
              <h1
                className="text-base font-black tracking-tight uppercase leading-tight"
                style={{ color: ACCENT_HEX }}
              >
                CCI PRODUCTION SYSTEM
              </h1>
              <p className="text-[11px] font-mono text-[#7B6D62]">
                Login Dashboard Produksi
              </p>
            </div>
          </div>

          <p className="text-xs text-[#6E6056]">
            Gunakan akun Supabase Auth (Bos = viewer, Operator = operator).
          </p>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-[#5B4F46] mb-1">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#8E8075] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  placeholder="nama@perusahaan.co.id"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl bg-[#FAF6F3] border border-[#D9CBBF] pl-9 pr-3 py-2 text-sm text-[#241C18] focus:outline-none focus:border-[#E87A3E]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5B4F46] mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#8E8075] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl bg-[#FAF6F3] border border-[#D9CBBF] pl-9 pr-3 py-2 text-sm text-[#241C18] focus:outline-none focus:border-[#E87A3E]"
                />
              </div>
            </div>
          </div>

          {authError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
              {authError}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#E87A3E] hover:bg-[#D76A2E] disabled:opacity-60 py-2.5 text-sm font-bold text-white transition"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LogIn className="w-4 h-4" />
            )}
            <span>{submitting ? 'Masuk...' : 'Masuk'}</span>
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
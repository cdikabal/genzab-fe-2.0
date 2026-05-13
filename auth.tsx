import React, { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from './supabase';

type AuthContextType = {
  loading: boolean;
  session: any;
  profile: any;

  sendOtp: (phone: string) => Promise<void>;
  verifyOtp: (phone: string, code: string) => Promise<void>;

  previewInvite: (token: string) => Promise<any>;

  signupWithInvite: (token: string, name: string) => Promise<void>;
  signupAsHost: (args: {
    name: string;
    eventTitle: string;
    eventTime: string;
    location?: string;
  }) => Promise<void>;

  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);

  // Fetch profile from DB
  const fetchProfile = async (userId: string) => {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();

    if (error) {
      setProfile(null);
      return;
    }

    setProfile(data);
  };

  // Init + listener
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session?.user?.id) {
        fetchProfile(data.session.user.id);
      }
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      if (session?.user?.id) {
        fetchProfile(session.user.id);
      } else {
        setProfile(null);
      }
    });

    return () => {
      sub.subscription.unsubscribe();
    };
  }, []);

  // Send OTP
  const sendOtp = async (phone: string) => {
    const { error } = await supabase.auth.signInWithOtp({
      phone,
      options: { shouldCreateUser: true },
    });

    if (error) throw error;
  };

  // Verify OTP
  const verifyOtp = async (phone: string, code: string) => {
    const { error } = await supabase.auth.verifyOtp({
      phone,
      token: code,
      type: 'sms',
    });

    if (error) throw error;
  };

  // Preview invite
  const previewInvite = async (token: string) => {
    const { data, error } = await supabase.rpc('preview_invite', {
      token,
    });

    if (error) throw error;
    return data;
  };

  // Signup with invite
  const signupWithInvite = async (token: string, name: string) => {
    const { error } = await supabase.rpc('signup_with_invite', {
      token,
      name,
      avatar: null,
    });

    if (error) throw error;

    // refresh profile
    const user = (await supabase.auth.getUser()).data.user;
    if (user?.id) await fetchProfile(user.id);
  };

  // Signup as host
  const signupAsHost = async ({
    name,
    eventTitle,
    eventTime,
    location,
  }: {
    name: string;
    eventTitle: string;
    eventTime: string;
    location?: string;
  }) => {
    const { error } = await supabase.rpc('signup_as_host', {
      name,
      avatar: null,
      event_title: eventTitle,
      event_time: eventTime,
      location,
    });

    if (error) throw error;

    const user = (await supabase.auth.getUser()).data.user;
    if (user?.id) await fetchProfile(user.id);
  };

  // Sign out
  const signOut = async () => {
    await supabase.auth.signOut();
    setProfile(null);
  };

  return (
    <AuthContext.Provider
      value={{
        loading,
        session,
        profile,
        sendOtp,
        verifyOtp,
        previewInvite,
        signupWithInvite,
        signupAsHost,
        signOut,
      }}>
      {children}
    </AuthContext.Provider>
  );
}

// Hook
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
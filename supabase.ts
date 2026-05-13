import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import 'react-native-url-polyfill/auto';

const SUPABASE_URL = 'https://ptnoueqfyxqzqveddkvl.supabase.co';

const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB0bm91ZXFmeXhxenF2ZWRka3ZsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY2NTM5NzcsImV4cCI6MjA5MjIyOTk3N30.6G18eof6uFilnxhq9G6dF4hrWo6Tlr1xI_Muo0PD1ZU';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
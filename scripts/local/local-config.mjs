// Settings for the LOCAL Supabase stack only (npx supabase start).
// The keys below are the standard local-development keys printed by `supabase status`;
// they only work against the Docker stack on this computer, never the live project.
// The owner and buyer logins are test accounts that exist only in that local stack.
export const LOCAL = {
  url: process.env.LOCAL_SUPABASE_URL ?? "http://127.0.0.1:54321",
  anonKey: process.env.LOCAL_SUPABASE_ANON_KEY ?? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0",
  serviceRoleKey: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU",
  owner: { email: "owner@tradescheme.test", password: "local-owner-test-only" },
  // Test numbers configured in supabase/config.jsonc (auth.sms.test_otp); code is always 123456.
  buyers: [
    { phone: "+919999900001", code: "123456" },
    { phone: "+919999900002", code: "123456" },
  ],
};

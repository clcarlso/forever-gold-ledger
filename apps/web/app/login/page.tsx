export default function LoginPage() {
  return (
    <>
      <h2>Sign in</h2>
      <p>Your ledger is private. Sign in with the Discord account you use with the bot.</p>
      <p><a href="/api/auth/login" style={{ color: "var(--gold)" }}>Sign in with Discord</a></p>
    </>
  );
}

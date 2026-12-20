import { redirect } from "next/navigation";
import { optionalSession } from "../../lib/server";

export default async function LoginPage() {
  if (await optionalSession()) redirect("/");
  return (
    <section className="login">
      <h2>Sign in</h2>
      <p>Your ledger is private. Sign in with the Discord account you use with the bot to see your profit charts, full ledger and item prices.</p>
      <a href="/api/auth/login" className="button discord">Sign in with Discord</a>
      <p className="muted">We only ask Discord for your user name and ID. Nothing is posted for you.</p>
    </section>
  );
}

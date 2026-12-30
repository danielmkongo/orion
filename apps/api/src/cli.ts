/**
 * Server command line. Things too sensitive for the web app, run by someone with access to the server.
 *
 *   pnpm --filter @orion/api ops <command> [email]
 */
import bcrypt from 'bcryptjs';
import { nanoid } from 'nanoid';
import { createInterface } from 'node:readline';
import { config } from './config/index.js';
import { connectMongoDB, disconnectMongoDB } from './db/mongoose.js';
import { User } from './models/User.js';
import { Organization } from './models/Organization.js';
import { passwordProblem } from './services/auth.service.js';

const PUBLISHED_PASSWORD = 'demo1234';

const HELP = `
  overseer <email>        Give an account the super_admin role (creates it when missing)
  set-password <email>    Set a new password and sign the account out everywhere
  disable <email>         Block an account and sign it out everywhere
  security-check          List accounts that still use a published password, and all super admins
  sign-out-everyone       End every session on the platform (use after a breach)
`;

/** Read a password without echoing it. Piped input works too. */
function askPassword(prompt: string): Promise<string> {
  return new Promise(resolve => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    process.stdout.write(prompt);
    if (process.stdin.isTTY) (rl as any)._writeToOutput = () => {};
    rl.once('line', line => { rl.close(); process.stdout.write('\n'); resolve(line.trim()); });
  });
}

async function newPassword(): Promise<string> {
  const password = await askPassword('New password (hidden): ');
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  return bcrypt.hash(password, 12);
}

async function main() {
  const [command, rawEmail] = process.argv.slice(2);
  const email = rawEmail?.toLowerCase();
  const needsEmail = ['overseer', 'set-password', 'disable'].includes(command);
  if (!command || (needsEmail && !email)) { console.log(HELP); return; }

  await connectMongoDB();
  const user = email ? await User.findOne({ email }) : null;

  switch (command) {
    case 'overseer': {
      if (user) {
        user.role = 'super_admin';
        user.isActive = true;
        await user.save();
      } else {
        const passwordHash = await newPassword();
        const org = await Organization.create({ name: 'Platform', slug: `platform-${nanoid(6).toLowerCase()}` });
        await User.create({ email, passwordHash, name: 'Overseer', role: 'super_admin', orgId: org._id });
      }
      console.log(`${email} is now a super admin.`);
      if (!config.platformAdmins.includes(email!)) console.log(`One more step: add it to PLATFORM_ADMIN_EMAILS and restart the API.`);
      break;
    }
    case 'set-password':
      if (!user) throw new Error('No such account');
      await User.updateOne({ _id: user._id }, { $set: { passwordHash: await newPassword(), sessions: [] } });
      console.log('Password changed. All sessions ended.');
      break;
    case 'disable':
      if (!user) throw new Error('No such account');
      await User.updateOne({ _id: user._id }, { $set: { isActive: false, sessions: [] } });
      console.log('Account disabled.');
      break;
    case 'security-check': {
      const users = await User.find().select('+passwordHash email role isActive').lean();
      const open: string[] = [];
      for (const u of users) if (await bcrypt.compare(PUBLISHED_PASSWORD, u.passwordHash)) open.push(u.email);
      console.log(open.length ? `Published password still set on:\n  ${open.join('\n  ')}` : 'No account uses the published password.');
      const supers = users.filter(u => u.role === 'super_admin').map(u => u.email);
      console.log(supers.length ? `Super admins:\n  ${supers.join('\n  ')}` : 'No super admins.');
      break;
    }
    case 'sign-out-everyone': {
      const res = await User.updateMany({}, { $set: { sessions: [] } });
      console.log(`Signed out ${res.matchedCount} accounts.`);
      break;
    }
    default:
      console.log(HELP);
  }
}

main()
  .catch(err => { console.error(`Error: ${err.message}`); process.exitCode = 1; })
  .finally(() => disconnectMongoDB());

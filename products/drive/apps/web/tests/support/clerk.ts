// Stands in for @clerk/nextjs/server. Tests choose who is signed in.
interface GithubAccount {
  id: string;
  username: string;
}

interface SignedInUser {
  clerkUserId: string;
  github: GithubAccount;
  /** Set to sign in again as the same person with another session. */
  sessionId?: string;
}

let current: SignedInUser | null = null;

export function signInAs(user: SignedInUser | null): void {
  current = user;
}

export function sessionIdOf(user: SignedInUser): string {
  return user.sessionId ?? `sess_${user.clerkUserId}`;
}

function clerkUser(user: SignedInUser) {
  return {
    id: user.clerkUserId,
    username: null,
    externalAccounts: [
      {
        provider: "oauth_github",
        providerUserId: user.github.id,
        username: user.github.username,
        verification: { status: "verified" },
      },
    ],
  };
}

const session = async () => ({
  userId: current?.clerkUserId ?? null,
  sessionId: current ? sessionIdOf(current) : null,
});

export const auth = Object.assign(session, {
  protect: async () => {
    if (!current) {
      throw new Error("Sign in first.");
    }
    return session();
  },
});

export async function currentUser() {
  return current ? clerkUser(current) : null;
}

export async function clerkClient() {
  return {
    users: {
      getUser: async () => {
        if (!current) {
          throw new Error("Sign in first.");
        }
        return clerkUser(current);
      },
    },
  };
}

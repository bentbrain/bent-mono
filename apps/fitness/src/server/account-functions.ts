import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { auth } from "@clerk/tanstack-react-start/server";
import {
  deleteFitnessAccount,
  hasPendingDeletion,
  recoverDeletion,
} from "./account-deletion";

const deletionOwner = z.string().startsWith("user_").max(255);
const deletionState = z.string().regex(/^[a-f0-9]{48}$/);

export const deleteAccount = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      owner: deletionOwner,
      state: deletionState,
      confirmation: z.literal("DELETE"),
    }),
  )
  .handler(({ data }) => deleteFitnessAccount(data.owner, data.state));

export const pendingDeletionOwner = createServerFn({ method: "GET" }).handler(
  async () => {
    if (
      !process.env.DATABASE_URL ||
      !process.env.CLERK_SECRET_KEY ||
      !process.env.VITE_CLERK_PUBLISHABLE_KEY
    )
      return null;
    const { userId } = await auth();
    return userId && (await hasPendingDeletion(userId)) ? userId : null;
  },
);

export const deletionReceipt = createServerFn({ method: "GET" })
  .validator(z.object({ owner: deletionOwner, state: deletionState }))
  .handler(({ data }) =>
    process.env.DATABASE_URL ? recoverDeletion(data.owner, data.state) : null,
  );

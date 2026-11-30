import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { auth } from "@clerk/tanstack-react-start/server";
import { deleteFitnessAccount, hasPendingDeletion } from "./account-deletion";

export const deleteAccount = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      owner: z.string().startsWith("user_").max(255),
      confirmation: z.literal("DELETE"),
    }),
  )
  .handler(({ data }) => deleteFitnessAccount(data.owner));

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

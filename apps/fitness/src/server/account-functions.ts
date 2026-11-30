import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { deleteFitnessAccount } from "./account-deletion";

export const deleteAccount = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      owner: z.string().startsWith("user_").max(255),
      confirmation: z.literal("DELETE"),
    }),
  )
  .handler(({ data }) => deleteFitnessAccount(data.owner));

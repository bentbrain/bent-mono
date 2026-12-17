import type { Access, CollectionConfig } from "payload";

const signedInWritable: Access = ({ req: { user } }) =>
  Boolean(user) && process.env.MIGRATION_MAINTENANCE_MODE !== "true";

export const Media: CollectionConfig = {
  slug: "media",
  access: {
    create: signedInWritable,
    delete: signedInWritable,
    read: () => true,
    update: signedInWritable,
  },
  fields: [
    {
      name: "alt",
      type: "text",
      required: true,
    },
    {
      name: "isNsfw",
      type: "checkbox",
      defaultValue: false,
    },
    {
      name: "categories",
      type: "relationship",
      relationTo: "categories",
      hasMany: true,
    },
  ],
  upload: {
    mimeTypes: ["image/*"],
  },
};

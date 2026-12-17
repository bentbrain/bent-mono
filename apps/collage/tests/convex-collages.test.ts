import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { convexTest } from "convex-test";

import schema from "../convex/schema";
import { api } from "../convex/_generated/api.js";

const modules = {
  "./_generated/server.js": () => import("../convex/_generated/server.js"),
  "./collages.ts": () => import("../convex/collages"),
  "./userPreferences.ts": () => import("../convex/userPreferences"),
};

function backend() {
  return convexTest(schema, modules);
}

type Backend = ReturnType<typeof backend>;

async function createCollage(
  app: Backend,
  userId: string,
  options: { public?: boolean; name?: string } = {},
) {
  const owner = app.withIdentity({ subject: userId });
  const collage = await owner.mutation(api.collages.create, {
    collageJson: JSON.stringify({ name: options.name ?? "collage" }),
    imageUrl: `https://example.invalid/${options.name ?? "collage"}.jpg`,
    nsfw: false,
  });
  if (options.public) {
    await owner.mutation(api.collages.update, {
      legacyId: collage.id,
      public: true,
    });
  }
  return collage.id;
}

async function storedCollage(app: Backend, legacyId: number) {
  return app.run((ctx) =>
    ctx.db
      .query("collages")
      .withIndex("by_legacy_id", (q) => q.eq("legacyId", legacyId))
      .unique(),
  );
}

await describe("collage ids", async () => {
  await it("continues after imported collages and then advances the counter", async () => {
    const app = backend();
    await app.run(async (ctx) => {
      for (const legacyId of [7, 41, 12]) {
        await ctx.db.insert("collages", {
          legacyId,
          userId: "imported",
          createdAt: legacyId,
          collageJson: "{}",
          imageUrl: `https://example.invalid/${legacyId}.jpg`,
          public: false,
          nsfw: false,
          version: 1,
        });
      }
    });

    const first = await createCollage(app, "owner");
    const second = await createCollage(app, "owner");

    assert.equal(first, 42);
    assert.equal(second, 43);
  });

  await it("starts new collages private, owned by the caller and at version 1", async () => {
    const app = backend();
    await assert.rejects(
      app.mutation(api.collages.create, {
        collageJson: "{}",
        imageUrl: "https://example.invalid/anonymous.jpg",
        nsfw: false,
      }),
      /Unauthenticated/,
    );

    const id = await createCollage(app, "owner");
    const stored = await storedCollage(app, id);
    assert.equal(stored?.userId, "owner");
    assert.equal(stored?.public, false);
    assert.equal(stored?.version, 1);
  });
});

await describe("collage edits", async () => {
  await it("keeps fields the caller leaves out and bumps the version", async () => {
    const app = backend();
    const id = await createCollage(app, "owner", { name: "original" });
    const owner = app.withIdentity({ subject: "owner" });

    await owner.mutation(api.collages.update, { legacyId: id, nsfw: true });

    const stored = await storedCollage(app, id);
    assert.equal(stored?.nsfw, true);
    assert.equal(stored?.collageJson, JSON.stringify({ name: "original" }));
    assert.equal(stored?.imageUrl, "https://example.invalid/original.jpg");
    assert.equal(stored?.public, false);
    assert.equal(stored?.version, 2);
  });

  await it("refuses updates and deletes from anyone but the owner", async () => {
    const app = backend();
    const id = await createCollage(app, "owner", {
      public: true,
      name: "original",
    });
    const other = app.withIdentity({ subject: "other" });

    await assert.rejects(
      app.mutation(api.collages.update, { legacyId: id, public: false }),
      /Unauthenticated/,
    );
    await assert.rejects(
      other.mutation(api.collages.update, {
        legacyId: id,
        imageUrl: "https://example.invalid/replaced.jpg",
      }),
      /Collage not found/,
    );
    await assert.rejects(
      app.mutation(api.collages.remove, { legacyId: id }),
      /Unauthenticated/,
    );
    await assert.rejects(
      other.mutation(api.collages.remove, { legacyId: id }),
      /Collage not found/,
    );

    const stored = await storedCollage(app, id);
    assert.equal(stored?.imageUrl, "https://example.invalid/original.jpg");
    assert.equal(stored?.public, true);
    assert.equal(stored?.deletedAt, undefined);
    assert.equal(stored?.version, 2);
  });

  await it("soft-deletes a collage and hides it everywhere it was listed", async () => {
    const app = backend();
    const kept = await createCollage(app, "owner", {
      public: true,
      name: "kept",
    });
    const deleted = await createCollage(app, "owner", {
      public: true,
      name: "deleted",
    });
    const owner = app.withIdentity({ subject: "owner" });
    const admin = app.withIdentity({ subject: "admin", role: "admin" });

    await owner.mutation(api.collages.remove, { legacyId: deleted });

    const stored = await storedCollage(app, deleted);
    assert.equal(typeof stored?.deletedAt, "number");
    assert.equal(stored?.version, 3);

    assert.equal(
      await owner.query(api.collages.getByLegacyId, { legacyId: deleted }),
      null,
    );
    const latest = await app.query(api.collages.getLatestPublic, {});
    assert.equal(latest?.legacyId, kept);
    const feed = await app.query(api.collages.getPublicByLegacyCursor, {
      limit: 10,
    });
    assert.deepEqual(
      feed.items.map((collage) => collage.legacyId),
      [kept],
    );
    for (const caller of [app, owner]) {
      const gallery = await caller.query(api.collages.getByUserOffset, {
        userId: "owner",
        limit: 10,
        offset: 0,
      });
      assert.deepEqual(
        gallery.map((collage) => collage.legacyId),
        [kept],
      );
    }
    const all = await admin.query(api.collages.getAllForAdmin, {
      limit: 10,
      offset: 0,
    });
    assert.deepEqual(
      all.map((collage) => collage.legacyId),
      [kept],
    );

    await assert.rejects(
      owner.mutation(api.collages.update, { legacyId: deleted, public: true }),
      /Collage not found/,
    );
    await assert.rejects(
      owner.mutation(api.collages.remove, { legacyId: deleted }),
      /Collage not found/,
    );
  });
});

await describe("public feed", async () => {
  await it("pages public collages newest first with an exclusive cursor", async () => {
    const app = backend();
    const publicIds: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      publicIds.push(await createCollage(app, "owner", { public: true }));
      await createCollage(app, "owner");
    }
    const newestFirst = [...publicIds].reverse();

    const first = await app.query(api.collages.getPublicByLegacyCursor, {
      limit: 2,
    });
    assert.deepEqual(
      first.items.map((collage) => collage.legacyId),
      newestFirst.slice(0, 2),
    );
    assert.equal(first.nextCursor, newestFirst[1]);

    const second = await app.query(api.collages.getPublicByLegacyCursor, {
      limit: 2,
      cursor: first.nextCursor,
    });
    assert.deepEqual(
      second.items.map((collage) => collage.legacyId),
      newestFirst.slice(2, 4),
    );

    const last = await app.query(api.collages.getPublicByLegacyCursor, {
      limit: 2,
      cursor: second.nextCursor,
    });
    assert.deepEqual(
      last.items.map((collage) => collage.legacyId),
      newestFirst.slice(4),
    );
    assert.equal(last.nextCursor, undefined);
  });

  await it("ends the feed when the last page is exactly full", async () => {
    const app = backend();
    await createCollage(app, "owner", { public: true });
    await createCollage(app, "owner", { public: true });

    const page = await app.query(api.collages.getPublicByLegacyCursor, {
      limit: 2,
    });
    assert.equal(page.items.length, 2);
    assert.equal(page.nextCursor, undefined);
  });

  await it("rejects page sizes outside 1 to 100", async () => {
    const app = backend();
    for (const limit of [0, 101, 2.5]) {
      await assert.rejects(
        app.query(api.collages.getPublicByLegacyCursor, { limit }),
        /Invalid page limit/,
      );
    }
  });
});

await describe("user galleries", async () => {
  await it("pages a gallery by offset newest first", async () => {
    const app = backend();
    const ids: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(await createCollage(app, "owner", { public: true }));
    }
    const newestFirst = [...ids].reverse();

    const page = await app.query(api.collages.getByUserOffset, {
      userId: "owner",
      limit: 2,
      offset: 2,
    });
    assert.deepEqual(
      page.map((collage) => collage.legacyId),
      newestFirst.slice(2, 4),
    );
  });

  await it("rejects invalid gallery pagination", async () => {
    const app = backend();
    for (const args of [
      { limit: 0, offset: 0 },
      { limit: 101, offset: 0 },
      { limit: 10, offset: -1 },
      { limit: 10, offset: 1.5 },
    ]) {
      await assert.rejects(
        app.query(api.collages.getByUserOffset, { userId: "owner", ...args }),
        /Invalid pagination arguments/,
      );
    }
  });
});

await describe("user preferences", async () => {
  await it("requires a signed-in user", async () => {
    const app = backend();
    await assert.rejects(
      app.query(api.userPreferences.getMine, {}),
      /Unauthenticated/,
    );
    await assert.rejects(
      app.mutation(api.userPreferences.upsertMine, { showNsfw: true }),
      /Unauthenticated/,
    );
  });

  await it("creates defaults, keeps unspecified settings and stays per user", async () => {
    const app = backend();
    const maya = app.withIdentity({ subject: "maya" });
    const other = app.withIdentity({ subject: "other" });

    assert.equal(await maya.query(api.userPreferences.getMine, {}), null);

    const created = await maya.mutation(api.userPreferences.upsertMine, {
      tutorialViewed: true,
    });
    assert.equal(created.showNsfw, false);
    assert.equal(created.tutorialViewed, true);
    assert.equal(created.version, 1);

    const updated = await maya.mutation(api.userPreferences.upsertMine, {
      showNsfw: true,
    });
    assert.equal(updated.showNsfw, true);
    assert.equal(updated.tutorialViewed, true);
    assert.equal(updated.version, 2);

    await maya.mutation(api.userPreferences.upsertMine, {
      tutorialViewed: false,
    });

    const stored = await maya.query(api.userPreferences.getMine, {});
    assert.equal(stored?.showNsfw, true);
    assert.equal(stored?.tutorialViewed, false);
    assert.equal(stored?.version, 3);
    assert.equal(await other.query(api.userPreferences.getMine, {}), null);
  });
});

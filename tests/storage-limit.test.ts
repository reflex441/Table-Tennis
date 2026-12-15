import { describe, expect, it } from "vitest";
import { storageLimitMb } from "@/lib/storage";

describe("storage meter limit", () => {
  it("is Supabase's free 500 MB only on Supabase; a database of your own has none", () => {
    expect(storageLimitMb({ DATABASE_URL: "postgresql://postgres.abc:pw@aws-0-ap-southeast-2.pooler.supabase.com:6543/postgres" })).toBe(500);
    expect(storageLimitMb({ DATABASE_URL: "postgresql://postgres:pw@db.abc.supabase.co:5432/postgres" })).toBe(500);
    expect(storageLimitMb({ DATABASE_URL: "postgresql://tt:tt@localhost:5433/table_tennis?schema=public" })).toBe(0);
    expect(storageLimitMb({})).toBe(0);
    expect(storageLimitMb({ STORAGE_LIMIT_MB: "8000", DATABASE_URL: "postgresql://tt:tt@localhost:5433/x" })).toBe(8000);
  });
});

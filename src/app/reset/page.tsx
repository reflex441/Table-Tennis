import { Suspense } from "react";
import { connection } from "next/server";
import { ResetForm } from "@/components/ResetForm";

export const metadata = { title: "Set a new password - TT Alarms" };

/** Set a password with a one-time reset key from the owner (Settings → Accounts). */
export default async function Page() {
  await connection();
  return (
    <div className="grid min-h-screen place-items-center px-4 py-8">
      <Suspense>
        <ResetForm />
      </Suspense>
    </div>
  );
}

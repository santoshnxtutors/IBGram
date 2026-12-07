import { redirect } from "next/navigation";

/** The legacy JSON admin store is retired; staff and access live on People. */
export default function UsersPage() {
  redirect("/admin/people");
}

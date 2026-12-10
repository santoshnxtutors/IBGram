import { notFound } from "next/navigation";

/**
 * Any /admin URL no route claims. Only the root not-found handles unmatched
 * URLs, so without this a missing admin page showed the public 404 while a
 * refused one showed admin/not-found.tsx — telling a visitor which admin
 * routes exist. Now both look the same.
 */
export default function AdminMissingPage(): never {
  notFound();
}

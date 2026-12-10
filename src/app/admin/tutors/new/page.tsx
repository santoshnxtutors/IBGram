import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { AdminTutorEditor } from "../../_components/AdminForms";
import { requireCapability } from "../../_lib/access";
import { Panel } from "../../_ui/page-shell";

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * Creating a tutor is the same power as editing one.
 */
export default async function AdminTutorNewPage() {
  const viewer = await requireCapability("tutors.edit");
  // The rate is finance: without money.rates the form has no rate or currency
  // field, and the rate is not on this list of things for them to do.
  const rates = viewer.capabilities.has("money.rates");

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Tutors"
        title="Create Tutor"
        description="Profile, curriculum, subjects, modes, location — and their login. Saving creates the account and emails them the password."
      />
      <AdminTutorEditor rates={rates} />

      {/*
        The last step of adding a tutor, stated before they start rather than
        discovered later.

        The login is part of the form above, required, because a step you are
        told to do later is a step that does not happen. What is left here is
        what is done in the editor: the rate (its Fees panel shows what the
        four plans would cost), and the one location that is the tutor's city.
      */}
      <Panel className="mt-4">
        <h2 className="ac-section" style={{ color: "var(--ac-ink-3)" }}>
          Still to do after you save
        </h2>
        <ol
          className="mt-2 ml-5 list-decimal"
          style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)", lineHeight: 1.6 }}
        >
          {rates && (
            <li>
              <strong>Set the hourly rate</strong> — every price a parent sees is derived from it. A tutor with no
              rate cannot be booked, and the site will not invent an average for them.
            </li>
          )}
          <li>
            <strong>Confirm the primary city</strong> — the one location that is their city, which the local
            pages match on.
          </li>
        </ol>
        <p className="mt-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          The login is not on this list: its email and password are required at the end of the form, and it
          is created in the same save as the profile. The rest is finished in the editor it opens. Primary
          city is required there: a blank one used to be filed as Gurgaon without saying so.
        </p>
      </Panel>
    </AdminShell>
  );
}

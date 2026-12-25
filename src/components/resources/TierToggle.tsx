"use client";

/**
 * "Full course | What Extended adds" above a syllabus explorer. Two native
 * radios: resources.css filters the tree from whichever is checked (`:has`),
 * so the switch works before (and without) JavaScript, and the page without
 * JavaScript shows the full course. Once hydrated, choosing "adds" also opens
 * the year groups, branches and topics that hold something to show.
 */
export function TierToggle({ name, tier }: { name: string; tier: string }) {
  const openAdds = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.currentTarget.value !== "adds" || !event.currentTarget.checked) return;
    const tree = event.currentTarget.closest(".rs-syl");
    tree?.querySelectorAll<HTMLDetailsElement>("details[data-adds-open]").forEach((d) => {
      d.open = true;
    });
  };
  return (
    <fieldset className="rs-syl-toggle">
      <legend className="sr-only">Show</legend>
      <label>
        <input type="radio" name={name} value="full" defaultChecked className="sr-only" />
        Full course
      </label>
      <label data-tier>
        <input type="radio" name={name} value="adds" onChange={openAdds} className="rs-syl-adds sr-only" />
        {`What ${tier} adds`}
      </label>
    </fieldset>
  );
}

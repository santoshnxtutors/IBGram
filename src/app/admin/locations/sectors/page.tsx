import { requireCapability } from "../../_lib/access";
import { LocationTypePage } from "../shared";

export default async function SectorsPage() {
  // The editor beside this table writes the location records behind public
  // pages, so a signed-in viewer must not reach it by typing the URL.
  await requireCapability("content.edit");
  return <LocationTypePage type="sector" title="Sectors" />;
}

import { BookOpenCheck, ClipboardCheck, Globe2, ShieldCheck } from "lucide-react";
import { TrustIndicators } from "@/components/home/TrustIndicators";
import { igcseTrustSignals } from "../content";

const icons = [BookOpenCheck, ClipboardCheck, Globe2, ShieldCheck];

export function IGCSETrustSignals() {
  return (
    <TrustIndicators
      caption="Practical IGCSE support for board routes, subjects and exams"
      stats={igcseTrustSignals.map((signal, index) => ({ ...signal, icon: icons[index] ?? ShieldCheck }))}
    />
  );
}

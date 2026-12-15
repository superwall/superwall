import { useTranslation } from "superwall/hooks";
import german from "../assets/de/pager.jpg";
import english from "../assets/pager.en.jpg";
import plain from "../assets/pager/pager.jpg";

const pager: Record<string, string> = { de: german, en: english };

export default function LocalizedPage() {
  const { locale } = useTranslation();
  return (
    <main>
      <img src={pager[locale] ?? english} alt="" />
      <img src={plain} alt="" />
    </main>
  );
}

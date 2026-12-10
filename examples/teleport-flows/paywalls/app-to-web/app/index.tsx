import { useHaptics } from "superwall/hooks";
import { useRouter } from "superwall/navigation";
import { Intro } from "@/components/Intro";

export default function Index() {
  const router = useRouter();
  const haptics = useHaptics();
  return (
    <Intro
      title="Read more, faster"
      body="Your plan opens in Safari, where you pay with Apple Pay and come back to the app."
    >
      <button
        type="button"
        className="button button--primary"
        onClick={() => {
          haptics.light();
          router.push("checkout");
        }}
      >
        Get started
      </button>
    </Intro>
  );
}

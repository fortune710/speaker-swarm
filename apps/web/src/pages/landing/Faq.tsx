import { BouncyAccordion } from "@/components/motion/bouncy-accordion";

const ITEMS = [
  { id: "install", title: "Do guests need to install anything?", description: "No. Guests open a link or enter the room code in their browser and their device becomes a speaker." },
  { id: "sync", title: "How well are devices kept in sync?", description: "Swarm aligns every device to the host clock and corrects drift continuously. Wi-Fi quality matters, so keep everyone on the same network." },
  { id: "platforms", title: "Which platforms are supported?", description: "Any modern browser on phones, tablets and computers. Desktop apps for macOS, Windows and Linux are available for hosts." },
  { id: "cost", title: "Does it cost anything?", description: "Swarm is free to use." },
  { id: "data", title: "Is my music uploaded anywhere?", description: "Audio goes from the host to the devices in the room. It is not stored on a server." },
];

export function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-2xl scroll-mt-20 px-4 py-20 sm:px-6">
      <h2 className="m-0 mb-10 text-center text-3xl font-bold tracking-tight text-ink font-display sm:text-4xl">
        Questions, answered
      </h2>
      <BouncyAccordion items={ITEMS} defaultValue="install" />
    </section>
  );
}

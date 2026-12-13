import { Faq } from "./landing/Faq";
import { Features } from "./landing/Features";
import { Footer } from "./landing/Footer";
import { Hero } from "./landing/Hero";
import { HowItWorks } from "./landing/HowItWorks";
import { LandingNav } from "./landing/LandingNav";

export function LandingPage() {
  return (
    <div className="bg-canvas text-ink">
      <LandingNav />
      <main>
        <Hero />
        <Features />
        <HowItWorks />
        <Faq />
      </main>
      <Footer />
    </div>
  );
}

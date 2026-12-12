import { useEffect, useState } from "react";
import QRCode from "qrcode";

export function QrCode({ value }: { value: string }) {
  const [svg, setSvg] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    void QRCode.toString(value, {
      type: "svg",
      errorCorrectionLevel: "H",
      margin: 2,
      color: { dark: "#000000", light: "#ffffff" },
    }).then((out) => {
      if (!cancelled) setSvg(out);
    });
    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <div
      className="grid place-items-center [&_svg]:h-auto [&_svg]:w-full"
      aria-label="Join QR code"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

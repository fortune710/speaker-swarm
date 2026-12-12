import { Link } from "react-router-dom";
import { BrandLogo } from "../../brand/BrandLogo";

export function BrandHeader() {
  return (
    <Link to="/" className="block px-3 pb-3 no-underline">
      <BrandLogo size="sm" shortName />
    </Link>
  );
}

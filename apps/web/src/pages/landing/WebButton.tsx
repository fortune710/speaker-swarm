import { useNavigate } from "react-router-dom";
import { Button } from "@/components/motion/button/base";
import { ArrowRightIcon } from "../../components/icons";

export function WebButton({
  size = "md",
  variant = "primary",
}: {
  size?: "sm" | "md" | "lg";
  variant?: "primary" | "outline" | "secondary";
}) {
  const navigate = useNavigate();
  return (
    <Button variant={variant} size={size} onClick={() => navigate("/start")}>
      Continue on web
      <ArrowRightIcon size={16} />
    </Button>
  );
}

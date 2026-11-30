import type { KetExpression } from "@bent/fitness-contracts/ket";
import { Ket } from "./ket";

export function PageTitle({
  children,
  expression,
}: {
  children: string;
  expression?: KetExpression;
}) {
  return (
    <div className="ket-row">
      <Ket expression={expression} motion continuous size={48} />
      <h1>{children}</h1>
    </div>
  );
}

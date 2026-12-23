import type { ComponentProps, ReactNode } from "react";

/** Styles plain MDX output via the `.prose` rules in globals.css. Extra props (e.g. `data-*`) go on the wrapper. */
export function Prose({
  children,
  className = "",
  ...rest
}: {
  children: ReactNode;
  className?: string;
} & Omit<ComponentProps<"div">, "children" | "className">) {
  return (
    <div {...rest} className={`prose ${className}`.trim()}>
      {children}
    </div>
  );
}

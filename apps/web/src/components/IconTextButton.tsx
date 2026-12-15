import type { ButtonHTMLAttributes, ReactNode } from "react";

type IconTextButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: ReactNode;
  labelClassName?: string;
  children?: ReactNode;
};

export function IconTextButton({
  icon,
  labelClassName,
  className,
  children,
  ...buttonProps
}: IconTextButtonProps) {
  const buttonClassName = ["icon-text-button", className]
    .filter(Boolean)
    .join(" ");
  const textClassName = ["icon-text-button__label", labelClassName]
    .filter(Boolean)
    .join(" ");

  return (
    <button {...buttonProps} className={buttonClassName}>
      <span className="icon-text-button__icon" aria-hidden="true">
        {icon}
      </span>
      {children !== undefined && children !== null ? (
        <span className={textClassName}>{children}</span>
      ) : null}
    </button>
  );
}

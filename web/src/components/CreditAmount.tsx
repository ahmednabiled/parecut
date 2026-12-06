import Icon from "./Icon";

export default function CreditAmount({
  value,
  suffix,
  size = 13,
  className = "",
}: {
  value: string | number;
  suffix?: string;
  size?: number;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1 font-mono ${className}`}>
      <Icon name="token" size={size} />
      <span aria-hidden="true">{value}</span>
      <span className="sr-only">{value} cr</span>
      {suffix ? <span>{suffix}</span> : null}
    </span>
  );
}

import { FileCode2, FileText } from "lucide-react";

export function formatFileSize(byteSize: number): string {
  const units = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
  let value = byteSize;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  let roundedValue = Math.round(value * 10) / 10;
  if (roundedValue >= 1000 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
    roundedValue = Math.round(value * 10) / 10;
  }

  const formattedValue = Number.isInteger(roundedValue)
    ? String(roundedValue)
    : roundedValue.toFixed(1);
  return `${formattedValue} ${units[unitIndex]}`;
}

export function FileTypeIcon({
  path,
  size = 16,
}: {
  path: string;
  size?: number;
}) {
  const codeFile = /\.(?:cjs|js|jsx|mjs|py|ts|tsx)$/i.test(path);
  const Icon = codeFile ? FileCode2 : FileText;
  return <Icon size={size} aria-hidden="true" />;
}

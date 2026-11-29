import clsx from 'clsx';
import type { ComponentProps } from 'react';

export function Card({ className, ...p }: ComponentProps<'div'>) {
  return <div {...p} className={clsx('rounded-xl border border-borde bg-white', className)} />;
}

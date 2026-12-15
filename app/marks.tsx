import {
  ArrowLeftRight,
  BriefcaseBusiness,
  Coffee,
  House,
  KeyRound,
  Landmark,
  Plane,
  ReceiptText,
  ShieldCheck,
  ShoppingBag,
  ShoppingBasket,
  TrainFront,
  Utensils,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { pairMovement } from "../core/ledger.ts";
import type { Entry } from "../core/ledger.ts";

const brands: [RegExp, string, string, ReactNode][] = [
  [
    /\brevolut\b/i,
    "#f6f7fa",
    "#131418",
    <svg viewBox="0 0 32 32">
      <path
        fill="currentColor"
        d="M8.4 6.7H18c8.6 0 10 10.3 2.7 12.1l5.2 6.4h-5.1l-7-9.2h4.1c4.1 0 4.1-5.7 0-5.7H8.4zm0 5.7h4.1v12.8H8.4z"
      />
    </svg>,
  ],
  [
    /\bcembra\b/i,
    "#ffcc32",
    "#18212c",
    <svg viewBox="0 0 32 32" fill="currentColor">
      <path d="M22.8 10.5a8.4 8.4 0 1 0 0 11L20 18.9a4.7 4.7 0 1 1 0-5.8Z M21 15h5v2.5h-5Z" />
    </svg>,
  ],
  [
    /\bubs\b/i,
    "#f5f5f5",
    "#c82622",
    <svg viewBox="0 0 32 32" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none">
      {[0, 120, 240].map((a) => (
        <g key={a} transform={`rotate(${a} 16 16)`}>
          <path d="M16 6.5v17m-2.5-3.4H16m-2.5 3.4H16" />
          <circle cx="16" cy="5.5" r="2.6" />
          <path d="M13.5 10.5h5" />
        </g>
      ))}
    </svg>,
  ],
  [
    /\b(?:IBKR|interactive brokers)\b/i,
    "#fafafa",
    "#e1232f",
    <svg viewBox="0 0 32 32" fill="currentColor">
      <circle cx="18" cy="8" r="4.2" />
      <path d="M5 15q12 0 22-7L16 29l-1-11z" />
      <path d="M6 12l6-1 3 3z" fill="#202427" />
    </svg>,
  ],
  [/\bswisscard\b/i, "#cc214b", "#fff", <b>S</b>],
  [/\b(?:abs|alternative bank)\b/i, "#427c3d", "#f7ffef", <b>a</b>],
  [/\bnbg\b/i, "#007c84", "#fff", <Landmark />],
  [
    /^coop\b/i,
    "#fff8ef",
    "#f27a13",
    <b className="coop">
      co<span>o</span>p
    </b>,
  ],
  [/^migros\b/i, "#f87e16", "white", <b className="mono-m">M</b>],
  [/^lidl\b/i, "#ffdd2a", "#2453a2", <b className="word">LIDL</b>],
  [/^aldi\b/i, "#17347c", "#fff", <b className="word">ALDI</b>],
  [/^alnatura\b/i, "#8f3055", "#fff", <b className="serif">A</b>],
  [
    /^sbb\b/i,
    "#ed2826",
    "#fff",
    <svg viewBox="0 0 32 32" stroke="currentColor" strokeWidth="2.65" fill="none">
      <path d="M3 16h26M10.5 9l-7 7 7 7m11-14 7 7-7 7M16 9v14" />
    </svg>,
  ],
  [
    /^spotify\b/i,
    "#39de77",
    "#082818",
    <svg viewBox="0 0 32 32" stroke="currentColor" strokeWidth="2.7" fill="none" strokeLinecap="round">
      <path d="M6 11q11-3.6 20 1.4" />
      <path d="M7.5 16q9.5-3 17.2 1.3" strokeWidth="2.35" />
      <path d="M9 20.6q7.1-2.2 14.1 1.3" strokeWidth="2" />
    </svg>,
  ],
  [
    /^swiss\b/i,
    "#df1825",
    "#fff",
    <svg viewBox="0 0 32 32">
      <path d="M14 7.5h4v6.5h6.5v4H18v6.5h-4V18H7.5v-4H14z" fill="currentColor" />
    </svg>,
  ],
  [/^netflix/i, "#141414", "#eb2636", <b>N</b>],
  [/^uber\b/i, "#090909", "#fff", <b className="word">Uber</b>],
  [/^hiltl/i, "#276248", "#fff", <b className="serif">H</b>],
  [/bakery|coffee|café/i, "#ddc6a6", "#584132", <Coffee />],
  [/athens.*rent/i, "#7367bb", "#fff", <KeyRound />],
  [/salary|payroll/i, "#2c6960", "#e0fff8", <BriefcaseBusiness />],
  [/rent|housing|miete/i, "#4b527e", "#dfdefd", <House />],
  [/grocer|supermarket/i, "#506648", "#e0f3cc", <ShoppingBasket />],
  [/dining|restaurant/i, "#745348", "#fbe4d8", <Utensils />],
  [/transport/i, "#295e7b", "#d7efff", <TrainFront />],
  [/travel|flight/i, "#475580", "#dae2ff", <Plane />],
  [/shopping/i, "#815775", "#ffe2f6", <ShoppingBag />],
  [/insurance/i, "#376a7e", "#dfefff", <ShieldCheck />],
];

export function Mark({ name, category, size = 30 }: { name: string; category?: string; size?: number }) {
  const found =
    brands.find(([p]) => p.test(name)) || (category ? brands.find(([p]) => p.test(category)) : undefined);
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: size * 0.57,
    background: found?.[1],
    color: found?.[2],
  };
  return (
    <span className="mark" aria-hidden style={style}>
      {found?.[3] ||
        (category === "Transfer" ? (
          <ArrowLeftRight />
        ) : category === "Account" ? (
          <Landmark />
        ) : (
          <ReceiptText />
        ))}
    </span>
  );
}

export function transfer(debit: Entry, credit: Entry) {
  const [from, to] = debit.cents < 0 ? [debit, credit] : [credit, debit];
  const kind = pairMovement(from, to);
  const title = {
    "top-up": /revolut/i.test(to.account) ? "Revolut top-up" : "Wallet top-up",
    payment: "Card payment",
    exchange: "Currency exchange",
    internal: "Internal transfer",
    funding: "Broker transfer",
    transfer: "Transfer",
  }[kind];
  return { from, to, title, kind };
}

export function TransferMark({ from, to }: { from: Entry; to: Entry }) {
  return (
    <span className="mark-pair">
      <Mark name={from.account} category="Account" size={23} />
      <Mark name={to.account} category="Account" size={23} />
    </span>
  );
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const env = {
  databaseUrl: required("DATABASE_URL"),
  port: Number(process.env.PORT ?? 4100),
  webOrigin: (process.env.WEB_ORIGIN ?? "http://localhost:3000").split(",").map((s) => s.trim()),
  jwtSecret: required("JWT_SECRET"),
  pinSecret: required("PIN_SECRET"),
  /** Outgoing email (monthly reports), e.g. smtps://user:password@smtp.example.com:465. Unset: email is off. */
  smtpUrl: process.env.SMTP_URL ?? "",
  mailFrom: process.env.MAIL_FROM ?? "Restro OS <reports@restro-os.local>",
  /** The web app's address, for links in emails. */
  publicWebUrl: process.env.PUBLIC_WEB_URL ?? "http://localhost:3000",
};

if (env.jwtSecret.length < 32 || env.pinSecret.length < 32) {
  throw new Error("JWT_SECRET and PIN_SECRET must be at least 32 characters");
}

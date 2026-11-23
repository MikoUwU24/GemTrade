export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Delivery port: SMTP to Mailpit in dev/test; the real provider arrives in P5/P8. */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

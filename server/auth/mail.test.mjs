import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { readAuthConfig } from "./config.mjs";
import {
  createMailer,
  describeMailError,
  mailMessages,
  titleCase,
} from "./mail.mjs";
import { DEFAULT_PLATFORM } from "../platform.mjs";

const smtp = (sent) => ({
  from: { name: "Family Hub", address: "studio@example.test" },
  transport: {
    sendMail: async (message) => {
      sent.push(message);
    },
  },
});

test("subjects are in title case and keep the deployment name as written", () => {
  const messages = mailMessages("the Lab");
  assert.equal(
    messages.invite({ name: "Ann", link: "https://x.test/a", hours: 72 })
      .subject,
    "You’re Invited to the Lab",
  );
  assert.equal(
    messages.recovery({ name: "Ann", link: "https://x.test/a", minutes: 30 })
      .subject,
    "Reset Your the Lab Password",
  );
  assert.equal(
    messages.code({ name: "Ann", code: "123456", minutes: 10 }).subject,
    "Your the Lab Sign-In Code",
  );
  assert.equal(
    messages.alert({ name: "Ann", title: "A backup code was used", event: "x" })
      .subject,
    "Security Alert: A Backup Code Was Used",
  );
  assert.equal(
    titleCase("single sign-on linked to the account"),
    "Single Sign-On Linked to the Account",
  );
});

test("emails are HTML with a button, the link written out, the logo inside, and a plain-text copy", async () => {
  const sent = [];
  const mailer = createMailer(
    smtp(sent),
    () => "Family Hub",
    async () => "#203040",
  );
  const link = "https://hub.example.test/studio/auth/recover#token&more";
  await mailer.send({
    to: "ann@example.test",
    ...mailMessages("Family Hub").recovery({
      name: '<Ann & "Bo">',
      link,
      minutes: 30,
    }),
  });
  const [message] = sent;
  assert.match(
    message.text,
    /https:\/\/hub\.example\.test\/studio\/auth\/recover#token&more/,
  );
  assert.match(
    message.html,
    /<a href="https:\/\/hub\.example\.test\/studio\/auth\/recover#token&amp;more"[^>]*>Choose a new password<\/a>/,
  );
  assert.match(message.html, /background:#203040/);
  assert.match(
    message.html,
    /color:#ffffff;text-decoration:none/,
    "light text on a dark accent",
  );
  assert.match(message.html, /Hello &lt;Ann &amp; &quot;Bo&quot;&gt;,/);
  assert.doesNotMatch(message.html, /<Ann/);
  assert.equal(message.attachments[0].cid, "studio-logo@homepage-studio");
  assert.match(message.html, /src="cid:studio-logo@homepage-studio"/);
});

test("a sign-in code shows as a code, and an unreadable accent falls back to the default", async () => {
  const sent = [];
  const mailer = createMailer(
    smtp(sent),
    () => "Family Hub",
    async () => {
      throw new Error("unreadable");
    },
  );
  await mailer.send({
    to: "ann@example.test",
    ...mailMessages("Family Hub").code({
      name: "Ann",
      code: "654321",
      minutes: 10,
    }),
  });
  assert.match(sent[0].html, />654321<\/td>/);
  assert.doesNotMatch(sent[0].html, /<a href/);
  assert.match(sent[0].text, /code is 654321/);
  await mailer.send({
    to: "ann@example.test",
    ...mailMessages("Family Hub").recovery({
      name: "Ann",
      link: "https://x.test/a",
      minutes: 30,
    }),
  });
  assert.ok(
    sent[1].html.includes(
      `border-radius:10px;background:${DEFAULT_PLATFORM.accent};`,
    ),
    "the button has the default accent",
  );
});

test("a name cannot reorder or widen an email: direction controls are left out and long names wrap", async () => {
  const sent = [];
  const mailer = createMailer(smtp(sent), () => "Family Hub");
  const name = `NAS\u202e\u2066${"x".repeat(150)}\u2069 نسخة`;
  const messages = mailMessages("Family Hub");
  await mailer.send({
    to: "ann@example.test",
    ...messages.monitor({
      title: `${name} is down`,
      lines: ["No answer", `Dashboard: ${name}`],
      link: "https://x.test/ops",
    }),
  });
  await mailer.send({
    to: "ann@example.test",
    ...messages.invite({ name, link: "https://x.test/a", hours: 72 }),
  });
  const shown = `NAS${"x".repeat(150)} نسخة`;
  assert.equal(sent[0].subject, `${shown} Is Down`);
  assert.ok(sent[1].text.startsWith(`Hello ${shown},`));
  for (const message of sent) {
    assert.ok(message.html.includes(shown), "the rest of the name is as typed");
    for (const part of [message.subject, message.text, message.html])
      assert.doesNotMatch(part, /[\u202a-\u202e\u2066-\u2069]/);
    assert.match(
      message.html,
      /<td class="card" style="[^"]*overflow-wrap:anywhere/,
    );
  }
});

test("every email is one centred card: logo, name, title, button or code, link and footer centred; the letter stays left", () => {
  const messages = mailMessages("Family Hub");
  const all = [
    messages.invite({ name: "Ann", link: "https://x.test/a", hours: 72 }),
    messages.recovery({ name: "Ann", link: "https://x.test/a", minutes: 30 }),
    messages.code({ name: "Ann", code: "123456", minutes: 10 }),
    messages.alert({
      name: "Ann",
      title: "A backup code was used",
      event: "A backup code was used.",
      link: "https://x.test/account",
    }),
  ];
  for (const message of all) {
    const html = message.html("#203040");
    const card = html.slice(html.indexOf('class="card"'));
    assert.ok(
      card.indexOf("cid:studio-logo@homepage-studio") > 0,
      "the logo is inside the card",
    );
    assert.match(html, /<h1 style="margin:0 0 20px;text-align:center;/);
    assert.match(
      html,
      /<p style="margin:0 0 16px;[^"]*">Hello Ann,<\/p>/,
      "the greeting is not centred",
    );
    assert.doesNotMatch(
      html.match(/<p[^>]*>Hello Ann,/)[0],
      /text-align:center/,
    );
    assert.match(
      html,
      /border-top:1px solid #e6e4eb;[^"]*">[^<]*(account|invited)/,
      "the footer sits inside the card under a line",
    );
  }
  const [invite, , code] = all.map((message) => message.html("#203040"));
  assert.match(
    invite,
    /<table role="presentation" align="center"[^>]*style="margin:8px auto 24px;"><tr><td align="center" style="border-radius:10px;/,
    "the button is centred",
  );
  assert.match(
    invite,
    /<p style="margin:4px 0 0;text-align:center;[^"]*">Button not working\?/,
    "the written-out link is centred",
  );
  assert.match(
    code,
    /<table role="presentation" align="center"[^>]*><tr><td align="center" style="padding:14px 22px;/,
    "the code is centred",
  );
});

test("without a sender name, mail comes from the deployment name", async () => {
  const sent = [];
  const config = readAuthConfig(
    { mailTransport: smtp(sent).transport },
    {
      STUDIO_PUBLIC_ORIGIN: "https://studio.example.test",
      STUDIO_SMTP_HOST: "smtp.example.test",
      STUDIO_SMTP_FROM_ADDRESS: "studio@example.test",
    },
  );
  await createMailer(config.smtp, () => "Family Hub").send({
    to: "ann@example.test",
    subject: "Hello",
    text: "Hello",
  });
  assert.deepEqual(sent[0].from, {
    name: "Family Hub",
    address: "studio@example.test",
  });
});

test("the mail password is never sent to a server that does not offer TLS", async (t) => {
  const commands = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.write("220 mail.test ESMTP\r\n");
    socket.on("data", (data) => {
      for (const line of data.toString().split("\r\n").filter(Boolean)) {
        commands.push(line.split(" ")[0]);
        socket.write(
          line.startsWith("EHLO")
            ? "250-mail.test\r\n250 AUTH PLAIN LOGIN\r\n"
            : "502 Not available\r\n",
        );
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const mailer = createMailer(
    {
      host: "127.0.0.1",
      port: server.address().port,
      secure: false,
      user: "studio",
      password: "mail-password",
      from: { name: null, address: "studio@example.test" },
    },
    () => "Family Hub",
  );
  await assert.rejects(
    mailer.send({ to: "ann@example.test", subject: "Hello", text: "Hello" }),
  );
  assert.ok(commands.includes("EHLO"));
  assert.ok(!commands.includes("AUTH"), commands.join(", "));
});

test("a mail failure is described in one short line, without the sign-in it was sent with", () => {
  const described = describeMailError({
    code: "EAUTH",
    responseCode: 535,
    response: `535 5.7.8\r\n\tSender refused\u0007${"x".repeat(400)}`,
    command: "AUTH PLAIN c3R1ZGlvAG1haWwtcGFzc3dvcmQ=",
    auth: { user: "smtp-user", pass: "mail-password" },
  });
  const [code, answer] = described.split(": ");
  assert.equal(code, "EAUTH 535");
  assert.ok(answer.startsWith("535 5.7.8 Sender refused xxx"));
  assert.equal(answer.length, 200);
  assert.doesNotMatch(described, /[\u0000-\u001f\u007f]/);
  assert.doesNotMatch(described, /AUTH PLAIN|smtp-user|mail-password/);
});

test("a sign-in reset has its own email, not the invitation", () => {
  const link = "https://x.test/a";
  const message = mailMessages("Family Hub").reset({
    name: "Ann",
    link,
    hours: 72,
  });
  assert.equal(message.subject, "Reset Your Family Hub Sign-In");
  const html = message.html("#203040");
  for (const text of [message.text, html]) {
    assert.ok(
      text.includes(
        "An administrator reset your sign-in. Use this link to set it up again.",
      ),
    );
    assert.ok(text.includes(link));
    assert.doesNotMatch(text, /created|invited/);
  }
});

test("a mail server's answer never passes on the user name or password it was sent, plain or encoded", async () => {
  const user = "smtp-user";
  const password = "p+ss(word)$";
  const base64 = (text) => Buffer.from(text).toString("base64");
  const echoes = [
    user,
    "SMTP-User",
    password,
    base64(user),
    base64(password),
    base64(`\u0000${user}\u0000${password}`),
  ];
  const answer = `535 5.7.8 Authentication failed for ${echoes.join(" and ")}`;
  const mailer = createMailer(
    {
      from: { name: null, address: "studio@example.test" },
      user,
      password,
      transport: {
        sendMail: async () => {
          throw Object.assign(new Error(`Invalid login: ${answer}`), {
            code: "EAUTH",
            responseCode: 535,
            response: answer,
          });
        },
      },
    },
    () => "Hub",
  );
  const failure = await mailer
    .send({ to: "ann@example.test", subject: "x", text: "x" })
    .then(
      () => null,
      (error) => error,
    );
  const described = describeMailError(failure);
  assert.match(described, /^EAUTH 535: 535 5\.7\.8 Authentication failed for /);
  for (const text of [described, failure.message, failure.response])
    for (const echo of echoes) assert.ok(!text.includes(echo), echo);
});

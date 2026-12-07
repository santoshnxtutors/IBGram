import { describe, expect, it } from "vitest";

import { isSnsCertificateUrl, classifySesNotification, sesAddress, suppressionWrite } from "../ses-events";

/**
 * The bounce/complaint classification, with no database anywhere near it.
 *
 * Every assertion here stands for a way the suppression list can go wrong in
 * production, and three of them are irreversible from the customer's side:
 * suppressing a transient bounce silently ends their receipts, missing a
 * complaint costs the whole domain its sending reputation, and quietly undoing
 * an operator's release makes the console lie about a decision somebody made.
 */

const mail = { messageId: "0100018e-ses-id" };

function bounce(bounceType: string, address = "Dead.Mailbox@Example.com") {
  return {
    notificationType: "Bounce",
    mail,
    bounce: {
      bounceType,
      bounceSubType: bounceType === "Permanent" ? "General" : "MailboxFull",
      bouncedRecipients: [{ emailAddress: address }],
    },
  };
}

describe("permanent bounces suppress", () => {
  it("suppresses, stamps the message, and carries the SES id", () => {
    const verdict = classifySesNotification(bounce("Permanent"));
    expect(verdict.suppress).toBe("bounce");
    expect(verdict.stamp).toBe("bounced");
    expect(verdict.providerId).toBe("0100018e-ses-id");
    expect(verdict.detail).toContain("Permanent");
  });

  it("lower-cases the address, because A@b.com and a@b.com are one inbox", () => {
    expect(classifySesNotification(bounce("Permanent")).addresses).toEqual(["dead.mailbox@example.com"]);
  });

  it("unwraps a display-name address, which would otherwise suppress nothing", () => {
    const verdict = classifySesNotification(bounce("Permanent", "Dead Mailbox <Dead@Example.com>"));
    expect(verdict.addresses).toEqual(["dead@example.com"]);
  });
});

describe("transient bounces must not suppress", () => {
  it("a full mailbox is not a dead address", () => {
    const verdict = classifySesNotification(bounce("Transient"));
    // Still stamped — it did bounce, and the email log should say so.
    expect(verdict.stamp).toBe("bounced");
    // But never suppressed: this would permanently stop a paying customer's
    // receipts over a mailbox that was full for an afternoon.
    expect(verdict.suppress).toBeNull();
    expect(suppressionWrite(verdict, null)).toBeNull();
  });

  it("Undetermined is treated as transient, because we do not know", () => {
    expect(classifySesNotification(bounce("Undetermined")).suppress).toBeNull();
  });

  it("a bounce with no type at all does not suppress either", () => {
    expect(classifySesNotification(bounce("")).suppress).toBeNull();
  });
});

describe("complaints suppress regardless", () => {
  const complaint = {
    notificationType: "Complaint",
    mail,
    complaint: {
      complaintFeedbackType: "abuse",
      complainedRecipients: [{ emailAddress: "Annoyed@Example.com" }],
    },
  };

  it("somebody pressed spam: suppress, whatever else is in the payload", () => {
    const verdict = classifySesNotification(complaint);
    expect(verdict.suppress).toBe("complaint");
    expect(verdict.stamp).toBe("complained");
    expect(verdict.addresses).toEqual(["annoyed@example.com"]);
    expect(verdict.detail).toContain("abuse");
  });
});

describe("everything else is a no-op, not an error", () => {
  it.each(["Delivery", "DeliveryDelay", "Send", "Open", "Click"])("ignores %s", (notificationType) => {
    const verdict = classifySesNotification({ notificationType, mail });
    expect(verdict.addresses).toEqual([]);
    expect(verdict.stamp).toBeNull();
    expect(verdict.suppress).toBeNull();
  });

  it("survives rubbish without throwing, so the endpoint can still answer 200", () => {
    for (const input of [null, undefined, 42, "nope", [], {}]) {
      expect(() => classifySesNotification(input)).not.toThrow();
      expect(classifySesNotification(input).suppress).toBeNull();
    }
  });

  it("reads the event-publishing shape as well as the SNS one", () => {
    const verdict = classifySesNotification({ ...bounce("Permanent"), notificationType: undefined, eventType: "Bounce" });
    expect(verdict.suppress).toBe("bounce");
  });
});

describe("a release an operator made is overridden out loud", () => {
  const verdict = classifySesNotification(bounce("Permanent"));

  it("says so in the detail rather than silently re-suppressing", () => {
    const write = suppressionWrite(verdict, { releasedAt: new Date("2026-02-04T09:00:00.000Z") });
    expect(write?.reason).toBe("bounce");
    expect(write?.detail).toContain("overriding the release of 2026-02-04");
  });

  it("leaves the detail clean when there was no release to override", () => {
    expect(suppressionWrite(verdict, { releasedAt: null })?.detail).toBe(verdict.detail);
    expect(suppressionWrite(verdict, null)?.detail).toBe(verdict.detail);
  });
});

describe("SNS redelivers, so the same notification twice is the same answer", () => {
  it("classifies identically", () => {
    expect(classifySesNotification(bounce("Permanent"))).toEqual(classifySesNotification(bounce("Permanent")));
  });

  it("writes the same suppression the second time over an active row", () => {
    const verdict = classifySesNotification(bounce("Permanent"));
    const first = suppressionWrite(verdict, null);
    // What the row looks like after the first write: suppressed, not released.
    const second = suppressionWrite(verdict, { releasedAt: null });
    expect(second).toEqual(first);
  });

  it("de-duplicates a notification that names the same inbox twice", () => {
    const verdict = classifySesNotification({
      notificationType: "Bounce",
      mail,
      bounce: {
        bounceType: "Permanent",
        bouncedRecipients: [{ emailAddress: "A@b.com" }, { emailAddress: "a@B.com" }],
      },
    });
    expect(verdict.addresses).toEqual(["a@b.com"]);
  });
});

describe("sesAddress", () => {
  it("is the one spelling everything else compares against", () => {
    expect(sesAddress("  Mixed.Case@Example.COM ")).toBe("mixed.case@example.com");
    expect(sesAddress("")).toBe("");
  });
});

describe("opens and clicks", () => {
  /**
   * Engagement is a different kind of fact from a bounce, and the tests that
   * matter here are the ones proving it stays that way. A bounce is about the
   * ADDRESS and changes what we may send it ever again; an open is about ONE
   * message and changes nothing about permission.
   */

  it("classifies an Open without suppressing or restamping", () => {
    const verdict = classifySesNotification({
      eventType: "Open",
      mail: { messageId: "ses-abc" },
      open: { timestamp: "2026-03-02T10:00:00Z" },
    });

    expect(verdict.engagement).toBe("opened");
    expect(verdict.providerId).toBe("ses-abc");
    // The two that would do damage.
    expect(verdict.suppress, "an open suppressed the address").toBeNull();
    expect(verdict.stamp, "an open overwrote the delivery status").toBeNull();
  });

  it("classifies a Click the same way", () => {
    const verdict = classifySesNotification({
      eventType: "Click",
      mail: { messageId: "ses-def" },
      click: { link: "https://www.ibgram.com/" },
    });

    expect(verdict.engagement).toBe("clicked");
    expect(verdict.suppress).toBeNull();
    expect(verdict.stamp).toBeNull();
  });

  it("carries no addresses for an engagement event", () => {
    /**
     * `addresses` means "addresses to act against" everywhere it is consumed,
     * and the webhook loops over it applying suppression logic. An open that
     * arrived with its recipient in that field would walk into the suppression
     * path — silencing the people who are actually reading the mail, which is
     * the worst possible population to lose.
     */
    for (const eventType of ["Open", "Click"]) {
      const verdict = classifySesNotification({
        eventType,
        mail: { messageId: "ses-x", destination: ["reader@example.com"] },
      });
      expect(verdict.addresses, `${eventType} carried addresses`).toEqual([]);
    }
  });

  it("still ignores the events that are genuinely nothing to act on", () => {
    // Delivery and Send must not become engagement now that two neighbouring
    // event types do.
    for (const eventType of ["Delivery", "DeliveryDelay", "Send", "Reject"]) {
      const verdict = classifySesNotification({ eventType, mail: { messageId: "ses-y" } });
      expect(verdict.engagement, `${eventType} was read as engagement`).toBeNull();
      expect(verdict.stamp).toBeNull();
      expect(verdict.suppress).toBeNull();
    }
  });

  it("reads the SNS notificationType spelling too", () => {
    // SES uses `eventType` for event publishing and `notificationType` for the
    // older SNS shape. Opens arrive in whichever one the topic is configured
    // for, and handling only one spelling means engagement silently never
    // records on half the possible setups.
    const verdict = classifySesNotification({
      notificationType: "Open",
      mail: { messageId: "ses-sns" },
    });
    expect(verdict.engagement).toBe("opened");
  });

  it("has no engagement when SES sends no message id", () => {
    // The writer needs `providerId` to know WHICH message was opened. Without
    // one there is nothing to attribute, and the "newest sent row" fallback
    // that is fine for a bounce would credit an open of last month's
    // newsletter to this morning's invoice.
    const verdict = classifySesNotification({ eventType: "Open", mail: {} });
    expect(verdict.engagement).toBe("opened");
    expect(verdict.providerId).toBeNull();
  });
});

describe("the SNS signing-certificate host", () => {
  /**
   * The hole: this accepted any host ending in `.amazonaws.com`, and **every
   * S3 bucket is one**. An attacker uploads their own signing certificate to
   * a public bucket, points `SigningCertURL` at it, signs a "bounce" for any
   * address, and the endpoint verifies it against the attacker's key — then
   * permanently suppresses a real customer's email.
   *
   * The topic-ARN check does not save us: it is read from the same message the
   * attacker wrote.
   */

  it("accepts the hosts SNS actually publishes from", () => {
    for (const url of [
      "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem",
      "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem",
      "https://sns.eu-west-2.amazonaws.com/x.pem",
      "https://sns.cn-north-1.amazonaws.com.cn/x.pem",
    ]) {
      expect(isSnsCertificateUrl(url), `${url} was rejected`).toBe(true);
    }
  });

  it("rejects an S3 bucket, which is the whole attack", () => {
    for (const url of [
      "https://attacker-bucket.s3.amazonaws.com/cert.pem",
      "https://my-bucket.s3.us-east-1.amazonaws.com/cert.pem",
      "https://anything.execute-api.us-east-1.amazonaws.com/cert.pem",
    ]) {
      expect(isSnsCertificateUrl(url), `${url} was ACCEPTED — forged bounces possible`).toBe(false);
    }
  });

  it("is anchored at both ends", () => {
    // An unanchored test is how a lookalike host gets in.
    for (const url of [
      "https://sns.evil.com.amazonaws.com.attacker.net/cert.pem",
      "https://notsns.us-east-1.amazonaws.com/cert.pem",
      "https://evil.com/sns.us-east-1.amazonaws.com/cert.pem",
      "https://sns.us-east-1.amazonaws.com.evil.com/cert.pem",
    ]) {
      expect(isSnsCertificateUrl(url), `${url} was ACCEPTED`).toBe(false);
    }
  });

  it("requires https", () => {
    // Plain HTTP means the certificate can be swapped in transit, which makes
    // the whole signature check theatre.
    expect(isSnsCertificateUrl("http://sns.us-east-1.amazonaws.com/cert.pem")).toBe(false);
  });

  it("is not fooled by host casing", () => {
    expect(isSnsCertificateUrl("https://SNS.US-EAST-1.AMAZONAWS.COM/cert.pem")).toBe(true);
    expect(isSnsCertificateUrl("https://Attacker.S3.AmazonAWS.com/cert.pem")).toBe(false);
  });

  it("rejects junk rather than throwing", () => {
    for (const junk of ["", "not a url", "//sns.us-east-1.amazonaws.com/x.pem"]) {
      expect(isSnsCertificateUrl(junk)).toBe(false);
    }
  });
});

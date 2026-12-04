import { describe, expect, it } from "vitest"
import { composeEmailDraft } from "../lib/email-draft"

describe("compose email", () => {
  it("uses the edited opener verbatim apart from internal citation markers", () => {
    expect(composeEmailDraft(["I saw the new pricing. [source-e6805c1d62220ce9]", "You bill by usage.", "How did you choose that model?"])).toEqual({
      subject: "",
      body: "I saw the new pricing.\nYou bill by usage.\nHow did you choose that model?",
    })
  })
})

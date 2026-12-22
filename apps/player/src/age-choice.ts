import { AGE_POLICIES, type AgeBand } from "./age-band";
import type { Choice } from "./story";
import { uiV2Enabled, formatUiV2DialogueText } from "./ui-v2";

export interface ChoicePresentation {
    label: string;
    spokenText: string;
    icon: string;
    style: "picture" | "hybrid" | "text";
}

export function resolveChoicePresentation(choice: Choice, band: AgeBand): ChoicePresentation {
    if (uiV2Enabled()) {
        const variant = band === "5-6" ? undefined : choice.ageVariants?.[band];
        const rawLabel = variant?.label ?? choice.text;
        const formattedLabel = formatUiV2DialogueText(rawLabel);
        let icon = variant?.icon ?? "choice";
        if (icon === "play" && /^(开始故事|开始|从头开始|start|start the story|start story)$/i.test(formattedLabel.trim())) {
            icon = "book-star";
        }
        return {
            label: formattedLabel,
            spokenText: variant?.spokenText ?? variant?.label ?? choice.text,
            icon,
            style: "picture",
        };
    }
    const variant = band === "5-6" ? undefined : choice.ageVariants?.[band];
    return {
        label: variant?.label ?? choice.text,
        spokenText: variant?.spokenText ?? variant?.label ?? choice.text,
        icon: variant?.icon ?? "choice",
        style: AGE_POLICIES[band].choiceStyle,
    };
}

import { Trans } from "@lingui/react/macro";
import { useContext } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { ResumeModelSettingsContext } from "./model-settings-context";

export function ProvidersSection() {
	const openSettings = useContext(ResumeModelSettingsContext);
	return (
		<section className="grid gap-2">
			<h2>
				<Trans>AI models</Trans>
			</h2>
			<p>
				<Trans>Choose text, transcription and speech models for your resume workspace in Nimi.</Trans>
			</p>
			{openSettings && (
				<Button onClick={() => openSettings()}>
					<Trans>Open model settings</Trans>
				</Button>
			)}
		</section>
	);
}

import { mountResume } from "./mount";

const dispose = mountResume({ carrier: "web" });
if (import.meta.hot) import.meta.hot.dispose(dispose);

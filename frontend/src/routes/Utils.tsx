import { Link } from "react-router-dom";
import { Card, Icon, PageHeader, SectionHeading, type IconName } from "../components/ui";
import "../styles/tools.css";

const TOOLS: { to: string; title: string; blurb: string; icon: IconName }[] = [
  {
    to: "/utils/mcq-reviewer",
    title: "MCQ Reviewer",
    blurb: "Upload a bulk MCQ workbook and get an AI-reviewed quality report: ambiguity, distractors, complexity match and skill-tag coverage.",
    icon: "sparkle",
  },
  {
    to: "/utils/taxonomy",
    title: "Skill taxonomy",
    blurb: "The master list of skill and topic tags the MCQ Reviewer checks question tags against.",
    icon: "list",
  },
  {
    to: "/utils/event-review",
    title: "Event question review",
    blurb: "Paste an event URL, see which library questions still need review, and track L1/L2 sign-off.",
    icon: "search",
  },
];

/** Landing page for the setter tools. Each card is a plain link, so a tool
 * owns its own URL and the browser's back button works normally. */
export function Utils() {
  return (
    <>
      <PageHeader title="Utils" lead="Tools for question setters." />
      <SectionHeading title="Setter tools" />
      <div className="tools-grid">
        {TOOLS.map((tool) => (
          <Link key={tool.to} to={tool.to} className="tools-card-link">
            <Card className="tools-card">
              <span className="tools-card-icon">
                <Icon name={tool.icon} size={22} />
              </span>
              <h3 className="card-title">{tool.title}</h3>
              <p className="tools-card-blurb">{tool.blurb}</p>
              <span className="tools-card-go">
                Open <Icon name="arrow-right" size={14} />
              </span>
            </Card>
          </Link>
        ))}
      </div>
    </>
  );
}

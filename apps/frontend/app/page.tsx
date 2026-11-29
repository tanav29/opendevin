import Link from "next/link";
import {
  IconArrowDown,
  IconArrowRight,
  IconCheck,
  IconCode,
  IconFileDiff,
  IconGitBranch,
  IconMessages,
  IconTerminal2,
} from "@tabler/icons-react";

import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";

import styles from "./landing.module.css";

const workflow = [
  {
    icon: IconGitBranch,
    title: "Connect a repository",
    description:
      "Sign in with GitHub, choose a repository and branch, and start an isolated sandbox.",
  },
  {
    icon: IconMessages,
    title: "Give the agent a task",
    description: "Describe the change you want. Follow the agent’s work and steer it as you go.",
  },
  {
    icon: IconFileDiff,
    title: "Review and ship",
    description:
      "Read the diff, run commands in the terminal, and preview the app before pushing a branch.",
  },
];

export default function LandingPage() {
  return (
    <div className={styles.landing}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand}>
          <span className={styles.mark}>
            <IconCode size={20} aria-hidden="true" />
          </span>
          OpenDevin
        </Link>
        <nav aria-label="Main navigation" className={styles.nav}>
          <a href="#workflow" className={styles.navWorkflow}>
            How it works
          </a>
          <Link
            className={buttonVariants({ variant: "outline", className: "min-h-11" })}
            href="/home"
          >
            Open workspace <IconArrowRight size={16} aria-hidden="true" />
          </Link>
        </nav>
      </header>

      <main id="main">
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.copy}>
            <h1 id="hero-title">
              From task to
              <br />
              working code.
            </h1>
            <p>
              Work with a coding agent in an isolated sandbox. Give it a task, see what changed, and
              run the app before you push.
            </p>
            <div className={styles.actions}>
              <Link
                className={buttonVariants({ size: "lg", className: "min-h-11 px-4" })}
                href="/home"
              >
                Open workspace <IconArrowRight size={18} aria-hidden="true" />
              </Link>
              <a
                className={buttonVariants({
                  variant: "ghost",
                  className: "min-h-11 text-muted-foreground",
                })}
                href="#workflow"
              >
                How it works <IconArrowDown size={16} aria-hidden="true" />
              </a>
            </div>
          </div>

          <figure className={styles.example}>
            <figcaption className={styles.caption}>An example OpenDevin session</figcaption>
            <Card className="gap-0 py-0">
              <CardHeader className={styles.windowBar}>
                <span>
                  <IconGitBranch size={15} aria-hidden="true" /> storefront / checkout-confirmation
                </span>
                <span className={styles.ready}>
                  <IconCheck size={15} aria-hidden="true" /> Sandbox ready
                </span>
              </CardHeader>
              <CardContent className={styles.session}>
                <h2>Add an order confirmation</h2>
                <blockquote>
                  Show the order number and a link back to the shop after checkout.
                </blockquote>
                <p>
                  <strong>OpenDevin</strong> added a confirmation view and ran the checkout tests.
                </p>
              </CardContent>
              <div className={styles.change}>
                <div className={styles.file}>
                  <IconFileDiff size={16} aria-hidden="true" /> app/checkout/success.tsx
                </div>
                <pre className={styles.diff}>
                  <code>
                    {
                      '+ <h1>Order confirmed</h1>\n+ <p>Order #{order.number}</p>\n+ <Link href="/shop">Back to shop</Link>'
                    }
                  </code>
                </pre>
              </div>
              <CardFooter className={styles.terminal}>
                <span>
                  <IconTerminal2 size={16} aria-hidden="true" /> pnpm test checkout
                </span>
                <span className={styles.ready}>
                  <IconCheck size={15} aria-hidden="true" /> 12 passed
                </span>
              </CardFooter>
            </Card>
          </figure>
        </section>

        <section id="workflow" className={styles.workflow} aria-labelledby="workflow-title">
          <h2 id="workflow-title">How it works</h2>
          <ol>
            {workflow.map(({ icon: Icon, title, description }) => (
              <li key={title}>
                <Icon size={23} stroke={1.7} aria-hidden="true" />
                <h3>{title}</h3>
                <p>{description}</p>
              </li>
            ))}
          </ol>
        </section>
      </main>

      <footer className={styles.footer}>
        <Link href="/" className={styles.brand}>
          OpenDevin
        </Link>
        <Link
          className={buttonVariants({
            variant: "ghost",
            className: "min-h-11 text-muted-foreground",
          })}
          href="/home"
        >
          Open workspace <IconArrowRight size={16} aria-hidden="true" />
        </Link>
      </footer>
    </div>
  );
}

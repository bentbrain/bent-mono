import { Card, CardContent } from "@/app/_components/ui/card";

function PrivacyPolicy() {
  return (
    <main className="container mx-auto max-w-(--breakpoint-lg) px-4 py-8">
      <Card>
        <CardContent className="mx-auto prose">
          <h1>Privacy Policy</h1>
          <p>
            <strong>Effective Date:</strong> 11th February 2025
          </p>

          <p>
            Thank you for visiting <strong>Maya&apos;s Collages</strong> (&quot;
            we,&quot; &quot;our,&quot; or &quot;us&quot;). Your privacy is
            important to us, and this Privacy Policy explains how we collect,
            use, and protect your personal information when you use our website{" "}
            <strong>https://maya-collage.bent.build</strong> (the
            &quot;Website&quot;). By accessing or using the Website, you agree
            to this Privacy Policy.
          </p>

          <h2>1. Information We Collect</h2>
          <ul>
            <li>
              <strong>Personal Information:</strong> When you interact with the
              Website, we may collect personal information such as your name,
              email address, and any other details you voluntarily provide.
            </li>
            <li>
              <strong>Usage Data:</strong> We collect information about your
              interactions with the Website, including IP address, browser type,
              pages visited, and device information.
            </li>
            <li>
              <strong>Uploaded Content:</strong> If you upload images, text, or
              other content to create collages, we may store and process this
              data for the purpose of providing the service.
            </li>
            <li>
              <strong>Cookies and Tracking Technologies:</strong> We use cookies
              and similar tracking technologies to enhance user experience and
              analyze website traffic.
            </li>
          </ul>

          <h2>2. How We Use Your Information</h2>
          <ul>
            <li>To provide, operate, and improve our Website and services.</li>
            <li>
              To personalize user experience and respond to customer inquiries.
            </li>
            <li>To analyze Website performance and usage trends.</li>
            <li>To maintain security and prevent fraudulent activities.</li>
            <li>
              To comply with legal obligations and enforce our Terms of Service.
            </li>
          </ul>

          <h2>3. Sharing Your Information</h2>
          <p>
            We do not sell or rent your personal information. However, we may
            share your data in the following situations:
          </p>
          <ul>
            <li>
              With service providers who assist in website operation, hosting,
              or analytics.
            </li>
            <li>
              If required by law, legal proceedings, or governmental requests.
            </li>
            <li>
              To protect our rights, property, or safety, or that of others.
            </li>
          </ul>

          <h2>4. Data Security</h2>
          <p>
            We implement appropriate security measures to protect your data from
            unauthorized access, alteration, or disclosure. However, no method
            of transmission over the Internet is 100% secure, and we cannot
            guarantee absolute security.
          </p>

          <h2>5. Your Choices and Rights</h2>
          <ul>
            <li>Opt-out of cookies through your browser settings.</li>
            <li>
              Request access, correction, or deletion of your personal
              information by contacting us at <strong>liamtc@icloud.com</strong>
              .
            </li>
            <li>
              Unsubscribe from marketing emails by following the opt-out
              instructions provided in the email.
            </li>
          </ul>

          <h2>6. Third-Party Links</h2>
          <p>
            Our Website may contain links to third-party sites. We are not
            responsible for the privacy practices of those sites and encourage
            you to review their policies before providing any personal data.
          </p>

          <h2>7. Children&apos;s Privacy</h2>
          <p>
            Our Website is not intended for children under the age of 13. We do
            not knowingly collect personal data from children. If we become
            aware of such data collection, we will take steps to delete it.
          </p>

          <h2>8. Changes to This Privacy Policy</h2>
          <p>
            We may update this Privacy Policy from time to time. Any changes
            will be posted on this page with the revised effective date. Your
            continued use of the Website after updates constitutes acceptance of
            the new policy.
          </p>

          <h2>9. Contact Us</h2>
          <p>
            If you have any questions about this Privacy Policy, please contact
            us at <strong>liamtc@icloud.com</strong>.
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

export default PrivacyPolicy;

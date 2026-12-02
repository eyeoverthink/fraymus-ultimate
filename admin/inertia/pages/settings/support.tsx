// Fraymus Ultimate: support page. Rewritten from Project NOMAD's: points at this project, and credits the original.
import { Head } from '@inertiajs/react'
import { IconExternalLink } from '@tabler/icons-react'
import SettingsLayout from '~/layouts/SettingsLayout'
import { BRAND } from '../../../constants/brand'

export default function SupportPage() {
  return (
    <SettingsLayout>
      <Head title={`Support the Project | ${BRAND.name}`} />
      <div className="xl:pl-72 w-full">
        <main className="px-12 py-6 max-w-4xl">
          <h1 className="text-4xl font-semibold mb-4">Support the Project</h1>
          <p className="text-text-muted mb-10 text-lg">
            {BRAND.name} is free and open source — no subscriptions, no paywalls. It is built on{' '}
            {BRAND.basedOn}, which is free and open source too.
          </p>

          <section className="mb-12">
            <h2 className="text-2xl font-semibold mb-3">{BRAND.name}</h2>
            <ul className="space-y-2 text-text-muted">
              <li>
                <a href={BRAND.repoUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                  Star the project on GitHub
                </a>
              </li>
              <li>
                <a href={`${BRAND.repoUrl}/issues`} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                  Report bugs and suggest features
                </a>
              </li>
            </ul>
          </section>

          <section className="mb-12">
            <h2 className="text-2xl font-semibold mb-3">The original: Project NOMAD</h2>
            <p className="text-text-muted mb-4">
              {BRAND.name} would not exist without Project NOMAD by Crosstalk Solutions. If it is useful to you, consider
              supporting the original project as well. (Crosstalk Solutions does not make or support {BRAND.name}.)
            </p>
            <div className="flex flex-wrap gap-4">
              <a
                href="https://ko-fi.com/crosstalk"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#FF5E5B] hover:bg-[#e54e4b] text-white font-semibold rounded-lg transition-colors"
              >
                Support Project NOMAD on Ko-fi
                <IconExternalLink size={18} />
              </a>
              <a href={BRAND.basedOnUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:underline font-medium">
                Project NOMAD on GitHub
                <IconExternalLink size={16} />
              </a>
            </div>
          </section>
        </main>
      </div>
    </SettingsLayout>
  )
}

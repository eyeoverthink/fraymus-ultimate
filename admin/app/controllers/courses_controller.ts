/**
 * Fraymus Ultimate: the Courses page — Kolibri course outlines without their videos, lesson search, and per-lesson
 * downloads. See CoursesService.
 */
import type { HttpContext } from '@adonisjs/core/http'
import { CoursesService } from '#services/courses_service'

const fail = (response: HttpContext['response'], err: unknown) =>
  response
    .status((err as { status?: number })?.status || 502)
    .send({ success: false, message: err instanceof Error ? err.message : 'Something went wrong.' })

export default class CoursesController {
  private courses = new CoursesService()

  async page({ inertia }: HttpContext) {
    return inertia.render('settings/courses', {})
  }

  async installed({ response }: HttpContext) {
    try {
      return { courses: await this.courses.installed() }
    } catch (err) {
      return fail(response, err)
    }
  }

  async catalog({ request, response }: HttpContext) {
    try {
      return { channels: await this.courses.catalog(String(request.input('q', ''))) }
    } catch (err) {
      return fail(response, err)
    }
  }

  async search({ request, response }: HttpContext) {
    try {
      return { lessons: await this.courses.search(String(request.input('q', ''))) }
    } catch (err) {
      return fail(response, err)
    }
  }

  async lesson({ params, response }: HttpContext) {
    try {
      return await this.courses.lesson(String(params.id))
    } catch (err) {
      return fail(response, err)
    }
  }

  async importOutline({ request, response }: HttpContext) {
    try {
      const job = await this.courses.importOutline(
        String(request.input('channelId', '')),
        String(request.input('title', '')) || undefined
      )
      return { success: true, job }
    } catch (err) {
      return fail(response, err)
    }
  }

  async importLesson({ params, response }: HttpContext) {
    try {
      return { success: true, job: await this.courses.importLesson(String(params.id)) }
    } catch (err) {
      return fail(response, err)
    }
  }

  async jobs() {
    return { jobs: this.courses.jobs() }
  }
}

import * as incubating from '@opentelemetry/semantic-conventions/incubating'
import * as semconv from '@opentelemetry/semantic-conventions'
import { describe, expect, it } from 'vitest'
import * as attr from '../src/attributes.js'
import * as ci from '../src/ci.js'

describe('incubating semantic-convention copies', () => {
  it('match the installed incubating export', () => {
    expect(attr.ATTR_SESSION_ID).toBe(incubating.ATTR_SESSION_ID)
    expect(attr.ATTR_TEST_CASE_NAME).toBe(incubating.ATTR_TEST_CASE_NAME)
    expect(attr.ATTR_TEST_SUITE_NAME).toBe(incubating.ATTR_TEST_SUITE_NAME)
    expect(attr.ATTR_TEST_CASE_RESULT_STATUS).toBe(
      incubating.ATTR_TEST_CASE_RESULT_STATUS
    )
    expect(attr.TEST_CASE_RESULT_STATUS_PASS).toBe(
      incubating.TEST_CASE_RESULT_STATUS_VALUE_PASS
    )
    expect(attr.TEST_CASE_RESULT_STATUS_FAIL).toBe(
      incubating.TEST_CASE_RESULT_STATUS_VALUE_FAIL
    )
    expect(ci.CICD_PIPELINE_NAME).toBe(incubating.ATTR_CICD_PIPELINE_NAME)
    expect(ci.CICD_PIPELINE_RUN_ID).toBe(incubating.ATTR_CICD_PIPELINE_RUN_ID)
    expect(ci.CICD_PIPELINE_RUN_URL_FULL).toBe(
      incubating.ATTR_CICD_PIPELINE_RUN_URL_FULL
    )
    expect(ci.VCS_REF_HEAD_NAME).toBe(incubating.ATTR_VCS_REF_HEAD_NAME)
    expect(ci.VCS_REF_HEAD_REVISION).toBe(incubating.ATTR_VCS_REF_HEAD_REVISION)
  })

  // Stable, not incubating: the incubating entry does not export it.
  it('matches the installed http.response.status_code and error.type', () => {
    expect(attr.ATTR_HTTP_RESPONSE_STATUS_CODE).toBe(
      semconv.ATTR_HTTP_RESPONSE_STATUS_CODE
    )
    expect(attr.ATTR_ERROR_TYPE).toBe(semconv.ATTR_ERROR_TYPE)
  })
})
